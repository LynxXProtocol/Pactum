#!/usr/bin/env node
/**
 * validate.mjs — Deployment & ABI manifest validator, drift checker, and selector (PACT-052).
 *
 * Zero-dependency Node ESM toolkit using only built-in modules plus the repo's
 * existing contract error discriminant parser (scripts/ci/check-numeric-ids.mjs).
 *
 * Commands:
 *   check         Validate manifests, ABI digests, mainnet review gate, secrets, and client drift
 *   generate-abi  Deterministically regenerate config/networks/abi/*.abi.json from Rust sources
 *   select        Resolve a reviewed contract deployment for an environment/contract pair
 *
 * Exit codes:
 *   0  Success / no drift detected
 *   1  Validation, drift, secret hygiene, or policy failure
 *   2  Usage error
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractContractErrorEnums } from '../../scripts/ci/check-numeric-ids.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_MANIFESTS_DIR = __dirname;
export const DEFAULT_CONTRACTS_DIR = path.join(REPO_ROOT, 'contracts');

export const MANIFEST_SCHEMA_VERSION = 1;
export const ABI_SCHEMA_VERSION = 1;
export const ASSET_SCHEMA_VERSION = 1;

export const SUPPORTED_ENVIRONMENTS = Object.freeze(['local', 'futurenet', 'testnet', 'mainnet']);
export const ASSET_ENVIRONMENTS = Object.freeze(['testnet', 'mainnet']);

export const NETWORK_PASSPHRASES = Object.freeze({
  local: 'Standalone Network ; February 2017',
  futurenet: 'Test SDF Future Network ; October 2022',
  testnet: 'Test SDF Network ; September 2015',
  mainnet: 'Public Global Stellar Network ; September 2015',
});

/**
 * Deployable Soroban contracts tracked in environment manifests.
 * Keys are logical contract names; `dir` is the workspace member directory under contracts/.
 */
export const DEPLOYABLE_CONTRACTS = Object.freeze([
  { name: 'registry', dir: 'registry', abiVersion: '1.0.0', storageSchemaVersion: 2 },
  { name: 'timelock', dir: 'timelock', abiVersion: '1.0.0', storageSchemaVersion: null },
  { name: 'state_channel', dir: 'state_channel', abiVersion: '1.0.0', storageSchemaVersion: null },
  { name: 'fraud_verifier', dir: 'fraud_verifier', abiVersion: '1.0.0', storageSchemaVersion: null },
  { name: 'pact_bridge', dir: 'pact_bridge', abiVersion: '1.0.0', storageSchemaVersion: null },
]);

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ACCOUNT_VERSION_BYTE = 6 << 3; // 48 ('G' StrKey prefix)
const CONTRACT_VERSION_BYTE = 2 << 3; // 16 ('C' StrKey prefix)
const ASSET_CODE_REGEX = /^[A-Z0-9]{1,12}$/;
const ASSET_KINDS = new Set(['native', 'classic', 'contract']);
const CANONICAL_SOURCE_KIND_BY_ASSET_KIND = Object.freeze({
  native: 'native-protocol',
  classic: 'classic-issuer',
  contract: 'sac-contract',
});
const SECRET_KEY_REGEX = /\bS[A-Z2-7]{55}\b/;
const SHA256_DIGEST_REGEX = /^sha256:[0-9a-f]{64}$/;
const HEX64_REGEX = /^[0-9a-f]{64}$/;
const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ISO_DATE_OR_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z)?$/;

const FORBIDDEN_KEY_NAMES = new Set([
  'secret',
  'secretkey',
  'privatekey',
  'seed',
  'seedphrase',
  'mnemonic',
  'password',
  'token',
  'apikey',
  'accesstoken',
  'credentials',
]);

const ALLOWED_REVIEW_STATUSES = new Set(['pending', 'in_review', 'approved', 'rejected']);

const PRIMITIVE_TYPES = new Set([
  '()',
  'bool',
  'u32',
  'i32',
  'u64',
  'i64',
  'u128',
  'i128',
  'u256',
  'i256',
  'Address',
  'Bytes',
  'BytesN',
  'Env',
  'Option',
  'Result',
  'String',
  'Symbol',
  'Timepoint',
  'Duration',
  'Val',
  'Vec',
  'Map',
  'MuxedAddress',
]);

const COMMAND_FLAG_SPECS = Object.freeze({
  check: Object.freeze({
    boolean: new Set(['abi-only', 'skip-client-drift', 'json']),
    value: new Set(['manifests-dir']),
  }),
  'generate-abi': Object.freeze({
    boolean: new Set(['json']),
    value: new Set(['manifests-dir']),
  }),
  select: Object.freeze({
    boolean: new Set(['require-signed-off', 'json']),
    value: new Set([
      'env',
      'contract',
      'manifests-dir',
      'expected-abi-version',
      'expected-code-hash',
      'override-contract-id',
    ]),
  }),
});

export class ManifestError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ManifestError';
    this.code = code;
    this.details = details;
  }
}

export function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

export function networkFingerprint(passphrase) {
  return sha256Hex(passphrase);
}

export function canonicalJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Computes CRC16-XMODEM checksum used by Stellar StrKey encoding.
 */
function crc16Xmodem(bytes) {
  let crc = 0x0000;
  for (let i = 0; i < bytes.length; i += 1) {
    let code = ((crc >>> 8) & 0xff) ^ bytes[i];
    code ^= code >>> 4;
    crc = (crc << 8) & 0xffff;
    crc ^= code;
    crc ^= (code << 5) & 0xffff;
    crc ^= (code << 12) & 0xffff;
  }
  return crc & 0xffff;
}

function decodeBase32(str) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < str.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(str[i]);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    return null;
  }
  return Uint8Array.from(out);
}

/**
 * Validates a Stellar Soroban contract ID (56-character C... StrKey with CRC16 checksum).
 */
export function isValidContractId(value) {
  if (typeof value !== 'string' || value.length !== 56 || value[0] !== 'C') {
    return false;
  }
  const decoded = decodeBase32(value);
  if (!decoded || decoded.length !== 35) {
    return false;
  }
  if (decoded[0] !== CONTRACT_VERSION_BYTE) {
    return false;
  }
  const payload = decoded.subarray(0, 33);
  const expected = crc16Xmodem(payload);
  const actual = decoded[33] | (decoded[34] << 8);
  return expected === actual;
}

/**
 * Validates a Stellar account public address (56-character G... StrKey with CRC16 checksum).
 */
export function isValidAccountId(value) {
  if (typeof value !== 'string' || value.length !== 56 || value[0] !== 'G') {
    return false;
  }
  const decoded = decodeBase32(value);
  if (!decoded || decoded.length !== 35) {
    return false;
  }
  if (decoded[0] !== ACCOUNT_VERSION_BYTE) {
    return false;
  }
  const payload = decoded.subarray(0, 33);
  const expected = crc16Xmodem(payload);
  const actual = decoded[33] | (decoded[34] << 8);
  return expected === actual;
}

/**
 * Validates an ISO date (YYYY-MM-DD) or UTC timestamp (YYYY-MM-DDTHH:MM:SS(.sss)?Z)
 * including real calendar date and time component bounds.
 */
export function isValidIsoDateOrTimestamp(value) {
  if (typeof value !== 'string') return false;
  const match = value.match(ISO_DATE_OR_TIMESTAMP_REGEX);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return false;
  }

  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) return false;
  }

  return true;
}

const EXPLORER_PATH_BY_ENV = Object.freeze({
  testnet: 'testnet',
  futurenet: 'futurenet',
  mainnet: 'public',
});

/**
 * Validates the trusted explorer base URL for an environment. Local sandboxes
 * have no trusted public explorer (must be null) so callers cannot fabricate a link.
 */
function validateExplorerBaseUrl(explorerBaseUrl, envName) {
  if (envName === 'local') {
    return explorerBaseUrl === null
      ? { ok: true }
      : { ok: false, reason: 'explorerBaseUrl must be null for local (no trusted public explorer).' };
  }
  if (typeof explorerBaseUrl !== 'string' || explorerBaseUrl.length === 0) {
    return { ok: false, reason: 'explorerBaseUrl must be an absolute https URL.' };
  }
  let parsed;
  try {
    parsed = new URL(explorerBaseUrl);
  } catch {
    return { ok: false, reason: 'explorerBaseUrl must be a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'explorerBaseUrl must use https.' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return {
      ok: false,
      reason: 'explorerBaseUrl must not contain credentials, query, or fragment.',
    };
  }
  const expectedPath = `/explorer/${EXPLORER_PATH_BY_ENV[envName]}`;
  if (parsed.hostname !== 'stellar.expert' || parsed.pathname.replace(/\/$/, '') !== expectedPath) {
    return { ok: false, reason: `explorerBaseUrl must be https://stellar.expert${expectedPath}.` };
  }
  return { ok: true };
}

/**
 * Parses and validates an RPC URL against environment protocol rules.
 */
function validateRpcUrl(rpcUrl, envName) {
  if (typeof rpcUrl !== 'string' || !rpcUrl.trim()) {
    return { ok: false, reason: 'rpcUrl must be a non-empty URL string.' };
  }
  let parsed;
  try {
    parsed = new URL(rpcUrl);
  } catch {
    return { ok: false, reason: 'rpcUrl is not a valid URL.' };
  }
  if (!parsed.hostname) {
    return { ok: false, reason: 'rpcUrl must include a hostname.' };
  }
  if (envName !== 'local' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'non-local rpcUrl must use https://.' };
  }
  if (envName === 'local' && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'local rpcUrl must use http:// or https://.' };
  }
  return { ok: true, parsed };
}

function readJsonFile(filePath) {
  const fileLabel = toPosixRel(filePath);
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    throw new ManifestError('MANIFEST_INVALID', `Failed to read JSON file at ${fileLabel}.`, {
      file: fileLabel,
    });
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Deliberately omit raw JSON parser message so secret-bearing excerpts cannot leak.
    throw new ManifestError('MANIFEST_INVALID', `Invalid JSON syntax in ${fileLabel}.`, {
      file: fileLabel,
    });
  }

  if (!isPlainObject(parsed)) {
    throw new ManifestError(
      'MANIFEST_INVALID',
      `${fileLabel}: manifest root must be a JSON object.`,
      { file: fileLabel },
    );
  }

  return parsed;
}

function toPosixRel(absPath, root = REPO_ROOT) {
  const rel = path.relative(root, absPath);
  if (!rel || rel.startsWith('..')) {
    return path.basename(absPath);
  }
  return rel.replace(/\\/g, '/');
}

function makeIssue(code, message, context = {}) {
  return { code, message, ...context };
}

/**
 * Recursively checks an object graph for secret keys or forbidden field names.
 * Never includes the offending value in the reported diagnostic message.
 */
export function scanForSecrets(value, contextPath = '$', issues = []) {
  if (typeof value === 'string') {
    if (SECRET_KEY_REGEX.test(value)) {
      issues.push(
        makeIssue(
          'SECRET_MATERIAL_DETECTED',
          `Potential Stellar secret key detected at ${contextPath} (value redacted).`,
          { field: contextPath },
        ),
      );
    }
    return issues;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      scanForSecrets(value[i], `${contextPath}[${i}]`, issues);
    }
    return issues;
  }

  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      const normalized = key.toLowerCase().replace(/[_-]/g, '');
      const fieldPath = `${contextPath}.${key}`;
      if (FORBIDDEN_KEY_NAMES.has(normalized)) {
        issues.push(
          makeIssue(
            'SECRET_MATERIAL_DETECTED',
            `Forbidden secret-bearing field name "${key}" at ${fieldPath} (value redacted).`,
            { field: fieldPath },
          ),
        );
      }
      scanForSecrets(entry, fieldPath, issues);
    }
  }

  return issues;
}

/**
 * Parses minimal workspace metadata from contracts/Cargo.toml.
 */
export function parseWorkspaceCargo(contractsDir = DEFAULT_CONTRACTS_DIR) {
  const cargoPath = path.join(contractsDir, 'Cargo.toml');
  if (!fs.existsSync(cargoPath)) {
    throw new ManifestError(
      'CARGO_NOT_FOUND',
      `Missing workspace Cargo.toml at ${toPosixRel(cargoPath)}.`,
      { file: toPosixRel(cargoPath) },
    );
  }

  const content = fs.readFileSync(cargoPath, 'utf8');
  const membersMatch = content.match(/members\s*=\s*\[([\s\S]*?)\]/);
  const members = membersMatch
    ? [...membersMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    : [];

  const sdkMatch = content.match(/soroban-sdk\s*=\s*"([^"]+)"/);
  const sorobanSdkVersion = sdkMatch ? sdkMatch[1] : null;

  return { members, sorobanSdkVersion };
}

/**
 * Parses package name, version, and soroban-sdk version from a crate's Cargo.toml.
 */
export function parseCrateCargo(crateDir, workspaceSdkVersion = null) {
  const cargoPath = path.join(crateDir, 'Cargo.toml');
  if (!fs.existsSync(cargoPath)) {
    throw new ManifestError(
      'CARGO_NOT_FOUND',
      `Missing crate Cargo.toml at ${toPosixRel(cargoPath)}.`,
      { file: toPosixRel(cargoPath) },
    );
  }

  const content = fs.readFileSync(cargoPath, 'utf8');
  const pkgSection = content.split(/^\s*\[(?!package\])/m)[0];
  const nameMatch = pkgSection.match(/^\s*name\s*=\s*"([^"]+)"/m);
  const versionMatch = pkgSection.match(/^\s*version\s*=\s*"([^"]+)"/m);

  let sorobanSdkVersion = workspaceSdkVersion;
  const sdkExplicit = content.match(/^\s*soroban-sdk\s*=\s*\{[^}]*version\s*=\s*"([^"]+)"/m);
  const sdkSimple = content.match(/^\s*soroban-sdk\s*=\s*"([^"]+)"/m);
  if (sdkExplicit) {
    sorobanSdkVersion = sdkExplicit[1];
  } else if (sdkSimple) {
    sorobanSdkVersion = sdkSimple[1];
  }

  return {
    crate: nameMatch ? nameMatch[1] : path.basename(crateDir),
    crateVersion: versionMatch ? versionMatch[1] : '0.0.0',
    sorobanSdkVersion,
  };
}

/**
 * Strips Rust line and block comments while preserving string literals.
 */
function stripRustComments(source) {
  let out = '';
  let i = 0;
  let inString = false;
  let inChar = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (inString) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }

    if (inChar) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") inChar = false;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      let depth = 1;
      while (i < source.length && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          if (source[i] === '\n') out += '\n';
          i += 1;
        }
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "'") {
      if (source[i + 2] === "'" || (source[i + 1] === '\\' && source[i + 3] === "'")) {
        inChar = true;
      }
      out += ch;
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function normalizeType(rawType) {
  return rawType
    .replace(/\s+/g, ' ')
    .replace(/\s*([<>,])\s*/g, '$1')
    .replace(/\s*::\s*/g, '::')
    .replace(/,/g, ', ')
    .trim();
}

function splitTopLevelByComma(list) {
  const parts = [];
  let current = '';
  let angle = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;

  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i];
    if (ch === '<') angle += 1;
    else if (ch === '>') angle = Math.max(0, angle - 1);
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace = Math.max(0, brace - 1);

    if (ch === ',' && angle === 0 && paren === 0 && bracket === 0 && brace === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function findMatchingDelimiter(text, openIndex, openChar, closeChar) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === openChar) depth += 1;
    else if (text[i] === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingBrace(text, openBraceIndex) {
  return findMatchingDelimiter(text, openBraceIndex, '{', '}');
}

/**
 * Extracts public contract methods from all #[contractimpl] blocks in a Soroban Rust source file.
 */
export function extractContractMethodsFromSource(rustSource) {
  const cleaned = stripRustComments(rustSource);
  const methods = [];

  const implAttrRegex = /#\[\s*contractimpl\s*\]/g;
  let attrMatch;
  while ((attrMatch = implAttrRegex.exec(cleaned)) !== null) {
    const afterAttr = cleaned.slice(attrMatch.index + attrMatch[0].length);
    const implMatch = afterAttr.match(/impl\s+[^{]+\{/);
    if (!implMatch) continue;

    const implStart =
      attrMatch.index + attrMatch[0].length + implMatch.index + implMatch[0].length - 1;
    const implEnd = findMatchingBrace(cleaned, implStart);
    if (implEnd === -1) continue;

    const body = cleaned.slice(implStart + 1, implEnd);

    let depth = 0;
    let i = 0;
    while (i < body.length) {
      if (depth === 0 && body.slice(i).startsWith('pub fn ')) {
        const fnHeaderMatch = body.slice(i).match(/^pub\s+fn\s+([A-Za-z0-9_]+)\s*\(/);
        if (fnHeaderMatch) {
          const name = fnHeaderMatch[1];
          const paramsOpen = i + fnHeaderMatch[0].length - 1;
          const paramsClose = findMatchingDelimiter(body, paramsOpen, '(', ')');

          if (paramsClose !== -1) {
            const rawParams = body.slice(paramsOpen + 1, paramsClose);
            const afterParams = body.slice(paramsClose + 1);
            const braceIdx = afterParams.indexOf('{');
            const returnSegment = braceIdx >= 0 ? afterParams.slice(0, braceIdx) : '';
            const retMatch = returnSegment.match(/->\s*([\s\S]+)/);
            const returns = retMatch ? normalizeType(retMatch[1]) : '()';

            const params = [];
            for (const rawParam of splitTopLevelByComma(rawParams)) {
              const colonIdx = rawParam.indexOf(':');
              if (colonIdx === -1) continue;
              const paramName = rawParam
                .slice(0, colonIdx)
                .replace(/^mut\s+/, '')
                .trim();
              const paramType = normalizeType(rawParam.slice(colonIdx + 1));
              if (paramType === 'Env' || paramType === '&Env') continue;
              params.push({ name: paramName, type: paramType });
            }

            methods.push({ name, params, returns });

            if (braceIdx >= 0) {
              const fnOpenBrace = paramsClose + 1 + braceIdx;
              const fnCloseBrace = findMatchingBrace(body, fnOpenBrace);
              if (fnCloseBrace !== -1) {
                i = fnCloseBrace + 1;
                continue;
              }
            }
          }
        }
      }

      if (body[i] === '{') depth += 1;
      else if (body[i] === '}') depth = Math.max(0, depth - 1);
      i += 1;
    }
  }

  methods.sort((a, b) => a.name.localeCompare(b.name));
  return methods;
}

/**
 * Strips leading Rust attributes like #[derive(...)] or #[cfg(...)].
 */
function stripLeadingAttributes(fragment) {
  let text = fragment.trim();
  while (text.startsWith('#[')) {
    const close = findMatchingDelimiter(text, 1, '[', ']');
    if (close === -1) break;
    text = text.slice(close + 1).trim();
  }
  return text;
}

/**
 * Extracts #[contracttype] struct and enum definitions from a Rust source string.
 */
function extractContractTypesFromSource(rustSource, moduleKey) {
  const cleaned = stripRustComments(rustSource);
  const defs = [];
  const attrRegex = /#\[\s*contracttype(?:\s*\([^)]*\))?\s*\]/g;
  let match;

  while ((match = attrRegex.exec(cleaned)) !== null) {
    let cursor = match.index + match[0].length;
    // Skip any intervening attributes (e.g. #[derive(...)], #[repr(...)]).
    while (cursor < cleaned.length) {
      while (cursor < cleaned.length && /\s/.test(cleaned[cursor])) cursor += 1;
      if (cleaned.slice(cursor, cursor + 2) === '#[') {
        const close = findMatchingDelimiter(cleaned, cursor + 1, '[', ']');
        if (close === -1) break;
        cursor = close + 1;
        continue;
      }
      break;
    }

    const header = cleaned.slice(cursor).match(/^(?:pub(?:\([^)]*\))?\s+)?(struct|enum)\s+([A-Za-z0-9_]+)\s*\{/);
    if (!header) continue;

    const kind = header[1];
    const name = header[2];
    const openBrace = cursor + header[0].length - 1;
    const closeBrace = findMatchingBrace(cleaned, openBrace);
    if (closeBrace === -1) continue;

    const body = cleaned.slice(openBrace + 1, closeBrace);

    if (kind === 'struct') {
      const fields = [];
      for (const rawField of splitTopLevelByComma(body)) {
        const fieldText = stripLeadingAttributes(rawField);
        const fieldMatch = fieldText.match(/^(?:pub(?:\([^)]*\))?\s+)?([A-Za-z0-9_]+)\s*:\s*([\s\S]+)$/);
        if (!fieldMatch) continue;
        fields.push({
          name: fieldMatch[1],
          type: normalizeType(fieldMatch[2]),
        });
      }
      defs.push({
        name,
        module: moduleKey,
        kind: 'struct',
        fields,
      });
    } else {
      const variants = [];
      let implicitIndex = 0;
      for (const rawVariant of splitTopLevelByComma(body)) {
        const variantText = stripLeadingAttributes(rawVariant);
        if (!variantText) continue;

        const tupleMatch = variantText.match(/^([A-Za-z0-9_]+)\s*\(([\s\S]*)\)$/);
        if (tupleMatch) {
          variants.push({
            name: tupleMatch[1],
            types: splitTopLevelByComma(tupleMatch[2]).map((t) => normalizeType(t)),
          });
          implicitIndex += 1;
          continue;
        }

        const structMatch = variantText.match(/^([A-Za-z0-9_]+)\s*\{([\s\S]*)\}$/);
        if (structMatch) {
          const vFields = [];
          for (const rawField of splitTopLevelByComma(structMatch[2])) {
            const fieldText = stripLeadingAttributes(rawField);
            const fMatch = fieldText.match(/^([A-Za-z0-9_]+)\s*:\s*([\s\S]+)$/);
            if (fMatch) {
              vFields.push({ name: fMatch[1], type: normalizeType(fMatch[2]) });
            }
          }
          variants.push({ name: structMatch[1], fields: vFields });
          implicitIndex += 1;
          continue;
        }

        const discrimMatch = variantText.match(/^([A-Za-z0-9_]+)\s*=\s*(-?\d+)$/);
        if (discrimMatch) {
          const value = Number(discrimMatch[2]);
          variants.push({ name: discrimMatch[1], value });
          implicitIndex = value + 1;
          continue;
        }

        const unitMatch = variantText.match(/^([A-Za-z0-9_]+)$/);
        if (unitMatch) {
          variants.push({ name: unitMatch[1], value: implicitIndex });
          implicitIndex += 1;
        }
      }
      defs.push({
        name,
        module: moduleKey,
        kind: 'enum',
        variants,
      });
    }
  }

  return defs;
}

function collectNonTestRsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'target' && entry.name !== '.git' && entry.name !== 'bin') {
        results.push(...collectNonTestRsFiles(full));
      }
    } else if (entry.name.endsWith('.rs')) {
      const lower = entry.name.toLowerCase();
      if (lower === 'test.rs' || lower.startsWith('test_') || lower === 'attacker_gate.rs' || lower === 'demo.rs') {
        continue;
      }
      results.push(full);
    }
  }
  return results.sort();
}

function moduleKeyForFile(srcDir, filePath) {
  const rel = path.relative(srcDir, filePath).replace(/\\/g, '/').replace(/\.rs$/, '');
  if (rel === 'lib') return '';
  return rel.replace(/\/mod$/, '').replace(/\//g, '::');
}

function extractReferencedTypeTokens(typeExpr) {
  const tokens = [];
  const regex = /(?:[A-Za-z_][A-Za-z0-9_]*::)*[A-Z][A-Za-z0-9_]*/g;
  let match;
  while ((match = regex.exec(typeExpr)) !== null) {
    const token = match[0];
    const parts = token.split('::');
    const bare = parts[parts.length - 1];
    if (PRIMITIVE_TYPES.has(bare)) continue;
    tokens.push({ qualified: token, bare });
  }
  return tokens;
}

/**
 * Extracts wire definitions of #[contracttype] structs/enums reachable from public method signatures.
 */
export function extractReachableContractTypes(crateDir, methods) {
  const srcDir = path.join(crateDir, 'src');
  const rsFiles = collectNonTestRsFiles(srcDir);
  const allDefs = [];

  for (const file of rsFiles) {
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.includes('#[contracttype]')) continue;
    const modKey = moduleKeyForFile(srcDir, file);
    allDefs.push(...extractContractTypesFromSource(raw, modKey));
  }

  const byQualified = new Map();
  const byBare = new Map();
  for (const def of allDefs) {
    const qName = def.module ? `${def.module}::${def.name}` : def.name;
    byQualified.set(qName, def);
    if (!byBare.has(def.name)) {
      byBare.set(def.name, []);
    }
    byBare.get(def.name).push(def);
  }

  const visited = new Map();
  const queue = [];

  function enqueueFromType(typeExpr) {
    for (const ref of extractReferencedTypeTokens(typeExpr)) {
      if (ref.qualified.includes('::') && byQualified.has(ref.qualified)) {
        const def = byQualified.get(ref.qualified);
        const key = def.module ? `${def.module}::${def.name}` : def.name;
        if (!visited.has(key)) {
          visited.set(key, def);
          queue.push(def);
        }
        continue;
      }
      const candidates = byBare.get(ref.bare);
      if (candidates) {
        for (const def of candidates) {
          const key = def.module ? `${def.module}::${def.name}` : def.name;
          if (!visited.has(key)) {
            visited.set(key, def);
            queue.push(def);
          }
        }
      }
    }
  }

  for (const method of methods) {
    for (const param of method.params) {
      enqueueFromType(param.type);
    }
    enqueueFromType(method.returns);
  }

  while (queue.length > 0) {
    const current = queue.shift();
    if (current.kind === 'struct') {
      for (const field of current.fields) {
        enqueueFromType(field.type);
      }
    } else if (current.kind === 'enum') {
      for (const variant of current.variants) {
        if (variant.types) {
          for (const t of variant.types) enqueueFromType(t);
        }
        if (variant.fields) {
          for (const f of variant.fields) enqueueFromType(f.type);
        }
      }
    }
  }

  const result = [...visited.entries()]
    .map(([qualifiedName, def]) => {
      const base = {
        name: qualifiedName,
        kind: def.kind,
      };
      return def.kind === 'struct'
        ? { ...base, fields: def.fields }
        : { ...base, variants: def.variants };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return result;
}

/**
 * Extracts #[contracterror] enums from a crate's non-test Rust sources,
 * reusing scripts/ci/check-numeric-ids.mjs.
 */
export function extractContractErrorsFromCrate(crateDir) {
  const srcDir = path.join(crateDir, 'src');
  const rsFiles = collectNonTestRsFiles(srcDir);
  const errors = [];

  for (const file of rsFiles) {
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.includes('#[contracterror]')) continue;
    const enums = extractContractErrorEnums(file);
    for (const e of enums) {
      for (const variant of e.variants) {
        errors.push({
          enum: e.enumName,
          name: variant.name,
          code: variant.value,
        });
      }
    }
  }

  errors.sort((a, b) => {
    const enumCmp = a.enum.localeCompare(b.enum);
    if (enumCmp !== 0) return enumCmp;
    if (a.code !== b.code) return a.code - b.code;
    return a.name.localeCompare(b.name);
  });

  return errors;
}

/**
 * Extracts a deterministic ABI manifest object for one deployable contract.
 */
export function extractContractAbi(contractSpec, contractsDir = DEFAULT_CONTRACTS_DIR) {
  const workspace = parseWorkspaceCargo(contractsDir);
  const crateDir = path.join(contractsDir, contractSpec.dir);
  const libPath = path.join(crateDir, 'src', 'lib.rs');

  if (!workspace.members.includes(contractSpec.dir)) {
    throw new ManifestError(
      'WORKSPACE_MEMBER_MISSING',
      `Contract "${contractSpec.name}" directory "${contractSpec.dir}" is not a member of contracts/Cargo.toml.`,
      { contract: contractSpec.name, dir: contractSpec.dir },
    );
  }

  if (!fs.existsSync(libPath)) {
    throw new ManifestError(
      'CONTRACT_SOURCE_MISSING',
      `Missing contract source at ${toPosixRel(libPath)}.`,
      { contract: contractSpec.name, file: toPosixRel(libPath) },
    );
  }

  const cargoMeta = parseCrateCargo(crateDir, workspace.sorobanSdkVersion);
  const source = fs.readFileSync(libPath, 'utf8');
  const methods = extractContractMethodsFromSource(source);
  const types = extractReachableContractTypes(crateDir, methods);
  const errors = extractContractErrorsFromCrate(crateDir);

  const hashPayload = {
    contract: contractSpec.name,
    crate: cargoMeta.crate,
    abiVersion: contractSpec.abiVersion,
    sorobanSdkVersion: cargoMeta.sorobanSdkVersion,
    methods,
    types,
    errors,
  };
  const abiHash = `sha256:${sha256Hex(JSON.stringify(hashPayload))}`;

  return {
    schemaVersion: ABI_SCHEMA_VERSION,
    contract: contractSpec.name,
    crate: cargoMeta.crate,
    crateVersion: cargoMeta.crateVersion,
    abiVersion: contractSpec.abiVersion,
    sorobanSdkVersion: cargoMeta.sorobanSdkVersion,
    source: `contracts/${contractSpec.dir}/src/lib.rs`,
    abiHash,
    methodCount: methods.length,
    typeCount: types.length,
    errorCount: errors.length,
    methods,
    types,
    errors,
  };
}

/**
 * Generates canonical ABI manifest JSON files under <manifestsDir>/abi/.
 */
export function generateAbiManifests({
  manifestsDir = DEFAULT_MANIFESTS_DIR,
  contractsDir = DEFAULT_CONTRACTS_DIR,
} = {}) {
  const abiDir = path.join(manifestsDir, 'abi');
  fs.mkdirSync(abiDir, { recursive: true });

  const written = [];
  for (const spec of DEPLOYABLE_CONTRACTS) {
    const abi = extractContractAbi(spec, contractsDir);
    const outPath = path.join(abiDir, `${spec.name}.abi.json`);
    const next = canonicalJson(abi);
    const prev = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (prev !== next) {
      fs.writeFileSync(outPath, next, 'utf8');
    }
    written.push({
      contract: spec.name,
      path: toPosixRel(outPath),
      abiVersion: abi.abiVersion,
      abiHash: abi.abiHash,
      methodCount: abi.methodCount,
      typeCount: abi.typeCount,
      errorCount: abi.errorCount,
      changed: prev !== next,
    });
  }

  return written;
}

function isCompleteArtifactReview(entry) {
  const review = entry?.artifactReview;
  return (
    isPlainObject(review) &&
    review.signedOff === true &&
    review.status === 'approved' &&
    typeof entry.codeHash === 'string' &&
    SHA256_DIGEST_REGEX.test(entry.codeHash) &&
    typeof review.reviewedBy === 'string' &&
    review.reviewedBy.trim().length > 0 &&
    isValidIsoDateOrTimestamp(review.reviewedAt) &&
    typeof review.evidence === 'string' &&
    review.evidence.trim().length > 0
  );
}

/**
 * Validates an artifactReview object and enforces mainnet / signed-off rules.
 */
function validateArtifactReview(environment, contractName, entry, issues, fileLabel) {
  const review = entry.artifactReview;
  const basePath = `contracts.${contractName}.artifactReview`;

  if (!isPlainObject(review)) {
    issues.push(
      makeIssue('MANIFEST_INVALID', `${fileLabel}: missing object ${basePath}.`, {
        file: fileLabel,
        environment,
        contract: contractName,
        field: basePath,
      }),
    );
    return;
  }

  if (!ALLOWED_REVIEW_STATUSES.has(review.status)) {
    issues.push(
      makeIssue(
        'MANIFEST_INVALID',
        `${fileLabel}: invalid ${basePath}.status. Expected one of: ${[...ALLOWED_REVIEW_STATUSES].join(', ')}.`,
        { file: fileLabel, environment, contract: contractName, field: `${basePath}.status` },
      ),
    );
  }

  if (typeof review.signedOff !== 'boolean') {
    issues.push(
      makeIssue('MANIFEST_INVALID', `${fileLabel}: ${basePath}.signedOff must be a boolean.`, {
        file: fileLabel,
        environment,
        contract: contractName,
        field: `${basePath}.signedOff`,
      }),
    );
  }

  if (review.reviewedAt !== null && review.reviewedAt !== undefined) {
    if (!isValidIsoDateOrTimestamp(review.reviewedAt)) {
      issues.push(
        makeIssue(
          'MANIFEST_INVALID',
          `${fileLabel}: ${basePath}.reviewedAt must be null or a valid ISO calendar date (YYYY-MM-DD) or UTC timestamp.`,
          { file: fileLabel, environment, contract: contractName, field: `${basePath}.reviewedAt` },
        ),
      );
    }
  }

  const claimsApproved = review.signedOff === true || review.status === 'approved';
  const hasCompleteReview = isCompleteArtifactReview(entry);

  if (claimsApproved && !hasCompleteReview) {
    issues.push(
      makeIssue(
        'INCOMPLETE_ARTIFACT_REVIEW',
        `${fileLabel}: ${contractName} marks artifact review approved/signed off without complete evidence (requires status="approved", signedOff=true, valid sha256 codeHash, reviewedBy, valid ISO reviewedAt, and evidence).`,
        { file: fileLabel, environment, contract: contractName, field: basePath },
      ),
    );
  }

  // Critical PACT-052 gate: mainnet contract IDs are excluded until artifact review is signed off.
  if (environment === 'mainnet' && entry.contractId !== null && !hasCompleteReview) {
    issues.push(
      makeIssue(
        'MAINNET_CONTRACT_UNREVIEWED',
        `${fileLabel}: mainnet contract "${contractName}" must exclude contractId (set to null) until artifact review is signed off with a verified sha256 codeHash and evidence.`,
        {
          file: fileLabel,
          environment,
          contract: contractName,
          field: `contracts.${contractName}.contractId`,
        },
      ),
    );
  }
}

/**
 * Validates manifest schemaVersion, environment, network, passphrase, fingerprint, and RPC URL.
 * Shared by both `validateManifests` (`check`) and `resolveContractDeployment` (`select`).
 */
function validateNetworkIdentity(manifest, envName, fileLabel, issues) {
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    issues.push(
      makeIssue(
        'MANIFEST_SCHEMA_MISMATCH',
        `${fileLabel}: expected schemaVersion ${MANIFEST_SCHEMA_VERSION}.`,
        { environment: envName, file: fileLabel, field: 'schemaVersion' },
      ),
    );
  }

  if (manifest.environment !== envName || manifest.network !== envName) {
    issues.push(
      makeIssue(
        'MANIFEST_NETWORK_MISMATCH',
        `${fileLabel}: environment and network must both equal "${envName}".`,
        { environment: envName, file: fileLabel },
      ),
    );
  }

  const expectedPassphrase = NETWORK_PASSPHRASES[envName];
  if (manifest.networkPassphrase !== expectedPassphrase) {
    issues.push(
      makeIssue(
        'MANIFEST_NETWORK_MISMATCH',
        `${fileLabel}: unexpected networkPassphrase for "${envName}". Expected "${expectedPassphrase}".`,
        { environment: envName, file: fileLabel, field: 'networkPassphrase' },
      ),
    );
  }

  const expectedFingerprint = networkFingerprint(expectedPassphrase);
  if (
    !HEX64_REGEX.test(String(manifest.networkFingerprint ?? '')) ||
    manifest.networkFingerprint !== expectedFingerprint
  ) {
    issues.push(
      makeIssue(
        'MANIFEST_NETWORK_MISMATCH',
        `${fileLabel}: networkFingerprint mismatch for "${envName}". Expected ${expectedFingerprint}.`,
        { environment: envName, file: fileLabel, field: 'networkFingerprint' },
      ),
    );
  }

  const rpcCheck = validateRpcUrl(manifest.rpcUrl, envName);
  if (!rpcCheck.ok) {
    issues.push(
      makeIssue('MANIFEST_INVALID', `${fileLabel}: ${rpcCheck.reason}`, {
        environment: envName,
        file: fileLabel,
        field: 'rpcUrl',
      }),
    );
  }

  const explorerCheck = validateExplorerBaseUrl(manifest.explorerBaseUrl, envName);
  if (!explorerCheck.ok) {
    issues.push(
      makeIssue('MANIFEST_INVALID', `${fileLabel}: ${explorerCheck.reason}`, {
        environment: envName,
        file: fileLabel,
        field: 'explorerBaseUrl',
      }),
    );
  }
}

/**
 * Validates all environment manifests and ABI manifests for schema, policy, secrets, and drift.
 */
export function validateManifests({
  manifestsDir = DEFAULT_MANIFESTS_DIR,
  contractsDir = DEFAULT_CONTRACTS_DIR,
  abiOnly = false,
  skipClientDrift = false,
} = {}) {
  const issues = [];
  const checkedAbis = [];
  const checkedEnvironments = [];
  const expectedAbis = new Map();

  // 1. Validate committed ABI manifests against Rust sources.
  for (const spec of DEPLOYABLE_CONTRACTS) {
    let expectedAbi;
    try {
      expectedAbi = extractContractAbi(spec, contractsDir);
      expectedAbis.set(spec.name, expectedAbi);
    } catch (err) {
      issues.push(
        makeIssue(err.code || 'ABI_EXTRACTION_FAILED', err.message, {
          contract: spec.name,
        }),
      );
      continue;
    }

    const abiPath = path.join(manifestsDir, 'abi', `${spec.name}.abi.json`);
    const abiLabel = toPosixRel(abiPath);

    if (!fs.existsSync(abiPath)) {
      issues.push(
        makeIssue(
          'ABI_MANIFEST_MISSING',
          `Missing ABI manifest ${abiLabel} for contract "${spec.name}". Run "npm run generate:abi".`,
          { contract: spec.name, file: abiLabel },
        ),
      );
      continue;
    }

    let actualAbi;
    try {
      actualAbi = readJsonFile(abiPath);
    } catch (err) {
      issues.push(makeIssue(err.code, err.message, { contract: spec.name, file: abiLabel }));
      continue;
    }

    // Secret scan first; if hit, do NOT emit further drift diagnostics containing raw document fields.
    const secretIssues = scanForSecrets(actualAbi, abiLabel);
    if (secretIssues.length > 0) {
      issues.push(...secretIssues);
      continue;
    }

    const expectedCanonical = canonicalJson(expectedAbi);
    const actualCanonical = canonicalJson(actualAbi);
    if (actualAbi.abiHash !== expectedAbi.abiHash || actualCanonical !== expectedCanonical) {
      issues.push(
        makeIssue(
          'ABI_DRIFT',
          `ABI manifest drift detected for "${spec.name}" at ${abiLabel}: expected hash ${expectedAbi.abiHash}, found ${typeof actualAbi.abiHash === 'string' && SHA256_DIGEST_REGEX.test(actualAbi.abiHash) ? actualAbi.abiHash : 'invalid-or-missing'}. Run "npm run generate:abi" and update environment manifests if intended.`,
          {
            contract: spec.name,
            file: abiLabel,
            expectedAbiHash: expectedAbi.abiHash,
            actualAbiHash:
              typeof actualAbi.abiHash === 'string' && SHA256_DIGEST_REGEX.test(actualAbi.abiHash)
                ? actualAbi.abiHash
                : null,
          },
        ),
      );
    }

    checkedAbis.push({
      contract: spec.name,
      abiVersion: expectedAbi.abiVersion,
      abiHash: expectedAbi.abiHash,
      methodCount: expectedAbi.methodCount,
      typeCount: expectedAbi.typeCount,
      errorCount: expectedAbi.errorCount,
    });
  }

  if (abiOnly) {
    return {
      valid: issues.length === 0,
      issues,
      checkedAbis,
      checkedEnvironments,
      checkedClients: [],
    };
  }

  // 2. Validate each environment manifest.
  let testnetRegistryId = null;

  for (const envName of SUPPORTED_ENVIRONMENTS) {
    const manifestPath = path.join(manifestsDir, `${envName}.json`);
    const fileLabel = toPosixRel(manifestPath);

    if (!fs.existsSync(manifestPath)) {
      issues.push(
        makeIssue('MANIFEST_NOT_FOUND', `Missing environment manifest ${fileLabel}.`, {
          environment: envName,
          file: fileLabel,
        }),
      );
      continue;
    }

    let manifest;
    try {
      manifest = readJsonFile(manifestPath);
    } catch (err) {
      issues.push(makeIssue(err.code, err.message, { environment: envName, file: fileLabel }));
      continue;
    }

    // Secret scan first; if hit, report only redacted findings and skip raw comparisons.
    const secretIssues = scanForSecrets(manifest, fileLabel);
    if (secretIssues.length > 0) {
      issues.push(...secretIssues);
      continue;
    }

    validateNetworkIdentity(manifest, envName, fileLabel, issues);

    if (!isPlainObject(manifest.contracts)) {
      issues.push(
        makeIssue('MANIFEST_INVALID', `${fileLabel}: missing contracts object.`, {
          environment: envName,
          file: fileLabel,
          field: 'contracts',
        }),
      );
      continue;
    }

    const expectedContractNames = new Set(DEPLOYABLE_CONTRACTS.map((c) => c.name));
    for (const actualContractName of Object.keys(manifest.contracts)) {
      if (!expectedContractNames.has(actualContractName)) {
        issues.push(
          makeIssue(
            'UNKNOWN_CONTRACT',
            `${fileLabel}: unknown contract "${actualContractName}" not declared in DEPLOYABLE_CONTRACTS.`,
            { environment: envName, file: fileLabel, contract: actualContractName },
          ),
        );
      }
    }

    for (const spec of DEPLOYABLE_CONTRACTS) {
      const entry = manifest.contracts[spec.name];
      if (!isPlainObject(entry)) {
        issues.push(
          makeIssue(
            'MANIFEST_INVALID',
            `${fileLabel}: missing contract entry "contracts.${spec.name}".`,
            { environment: envName, file: fileLabel, contract: spec.name },
          ),
        );
        continue;
      }

      if (entry.contractId !== null && !isValidContractId(entry.contractId)) {
        issues.push(
          makeIssue(
            'INVALID_CONTRACT_ID',
            `${fileLabel}: contracts.${spec.name}.contractId must be null or a valid checksummed 56-character Soroban contract ID (C...).`,
            { environment: envName, file: fileLabel, contract: spec.name },
          ),
        );
      }

      if (
        entry.codeHash !== null &&
        (typeof entry.codeHash !== 'string' || !SHA256_DIGEST_REGEX.test(entry.codeHash))
      ) {
        issues.push(
          makeIssue(
            'INVALID_CODE_HASH',
            `${fileLabel}: contracts.${spec.name}.codeHash must be null or formatted as "sha256:<64-lowercase-hex>".`,
            { environment: envName, file: fileLabel, contract: spec.name },
          ),
        );
      }

      if (typeof entry.abiVersion !== 'string' || !SEMVER_REGEX.test(entry.abiVersion)) {
        issues.push(
          makeIssue(
            'MANIFEST_INVALID',
            `${fileLabel}: contracts.${spec.name}.abiVersion must be a semver string.`,
            { environment: envName, file: fileLabel, contract: spec.name },
          ),
        );
      }

      if (typeof entry.abiHash !== 'string' || !SHA256_DIGEST_REGEX.test(entry.abiHash)) {
        issues.push(
          makeIssue(
            'MANIFEST_INVALID',
            `${fileLabel}: contracts.${spec.name}.abiHash must be formatted as "sha256:<64-lowercase-hex>".`,
            { environment: envName, file: fileLabel, contract: spec.name },
          ),
        );
      }

      const expectedAbi = expectedAbis.get(spec.name);
      if (expectedAbi) {
        if (entry.crate !== expectedAbi.crate) {
          issues.push(
            makeIssue(
              'ABI_DRIFT',
              `${fileLabel}: contracts.${spec.name}.crate does not match expected crate "${expectedAbi.crate}".`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
        if (entry.crateVersion !== expectedAbi.crateVersion) {
          issues.push(
            makeIssue(
              'ABI_DRIFT',
              `${fileLabel}: contracts.${spec.name}.crateVersion does not match expected version "${expectedAbi.crateVersion}".`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
        if (entry.abiVersion !== expectedAbi.abiVersion) {
          issues.push(
            makeIssue(
              'ABI_DRIFT',
              `${fileLabel}: contracts.${spec.name}.abiVersion does not match expected version "${expectedAbi.abiVersion}".`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
        if (entry.abiHash !== expectedAbi.abiHash) {
          issues.push(
            makeIssue(
              'ABI_DRIFT',
              `${fileLabel}: contracts.${spec.name}.abiHash drifted from contract source (expected ${expectedAbi.abiHash}).`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
      }

      const expectedAbiManifest = `config/networks/abi/${spec.name}.abi.json`;
      if (entry.abiManifest !== expectedAbiManifest) {
        issues.push(
          makeIssue(
            'MANIFEST_INVALID',
            `${fileLabel}: contracts.${spec.name}.abiManifest must equal "${expectedAbiManifest}".`,
            { environment: envName, file: fileLabel, contract: spec.name },
          ),
        );
      }

      validateArtifactReview(envName, spec.name, entry, issues, fileLabel);

      if (envName === 'testnet' && spec.name === 'registry') {
        testnetRegistryId = entry.contractId;
      }
    }

    checkedEnvironments.push({
      environment: envName,
      networkFingerprint: manifest.networkFingerprint,
      contractCount: Object.keys(manifest.contracts).length,
      pinnedContractIds: Object.entries(manifest.contracts)
        .filter(([, entry]) => isPlainObject(entry) && entry.contractId !== null)
        .map(([name]) => name),
    });
  }

  // 3. Validate client/deployment config consistency against pinned testnet registry ID.
  const checkedClients = skipClientDrift ? [] : validateClientDrift(testnetRegistryId, issues);

  return {
    valid: issues.length === 0,
    issues,
    checkedAbis,
    checkedEnvironments,
    checkedClients,
  };
}

function validateAssetReview(envName, assetId, entry, issues, fileLabel) {
  const review = entry.review;
  if (!isPlainObject(review)) {
    issues.push(
      makeIssue(
        envName === 'mainnet' ? 'MAINNET_ASSET_UNREVIEWED' : 'ASSET_REVIEW_INVALID',
        `${fileLabel}: assets["${assetId}"] is missing a review record.`,
        { environment: envName, file: fileLabel, assetId },
      ),
    );
    return;
  }
  if (!ALLOWED_REVIEW_STATUSES.has(review.status)) {
    issues.push(
      makeIssue('ASSET_REVIEW_INVALID', `${fileLabel}: assets["${assetId}"].review.status is invalid.`, {
        environment: envName,
        file: fileLabel,
        assetId,
      }),
    );
    return;
  }
  const complete =
    review.status === 'approved' &&
    typeof review.verifiedBy === 'string' &&
    review.verifiedBy.trim().length > 0 &&
    isValidIsoDateOrTimestamp(review.verifiedAt) &&
    typeof review.evidence === 'string' &&
    review.evidence.trim().length > 0;
  if (!complete) {
    const isMainnet = envName === 'mainnet';
    issues.push(
      makeIssue(
        isMainnet ? 'MAINNET_ASSET_UNREVIEWED' : 'ASSET_REVIEW_INCOMPLETE',
        isMainnet
          ? `${fileLabel}: assets["${assetId}"] on mainnet requires an approved review with verifiedBy, verifiedAt (ISO date/timestamp), and evidence; unreviewed assets fail closed.`
          : `${fileLabel}: assets["${assetId}"] must carry an approved review with verifiedBy, verifiedAt (ISO date/timestamp), and evidence.`,
        { environment: envName, file: fileLabel, assetId },
      ),
    );
  }
}

/**
 * Validates per-environment asset manifests (PACT-011).
 *
 * Enforces canonical asset identifiers (native / CODE:ISSUER / C...), StrKey
 * checksum validation for issuers and SAC contracts, one canonical issuer or
 * contract per asset code per network, review sign-off, and cross-network
 * contamination rules (no testnet value may appear in the mainnet manifest).
 */
export function validateAssetManifests({ manifestsDir = DEFAULT_MANIFESTS_DIR } = {}) {
  const issues = [];
  const checkedAssets = [];
  const checkedEnvironments = [];
  const mainnetIdentifiers = new Map();
  const nonMainnetIdentifiers = new Map();

  for (const envName of ASSET_ENVIRONMENTS) {
    const manifestPath = path.join(manifestsDir, 'assets', `${envName}.json`);
    const fileLabel = toPosixRel(manifestPath);

    if (!fs.existsSync(manifestPath)) {
      issues.push(
        makeIssue('ASSET_MANIFEST_NOT_FOUND', `Missing asset manifest ${fileLabel}.`, {
          environment: envName,
          file: fileLabel,
        }),
      );
      continue;
    }

    let manifest;
    try {
      manifest = readJsonFile(manifestPath);
    } catch (err) {
      issues.push(makeIssue(err.code, err.message, { environment: envName, file: fileLabel }));
      continue;
    }

    const secretIssues = scanForSecrets(manifest, fileLabel);
    if (secretIssues.length > 0) {
      issues.push(...secretIssues);
      continue;
    }

    if (!isPlainObject(manifest) || manifest.schemaVersion !== ASSET_SCHEMA_VERSION) {
      issues.push(
        makeIssue(
          'ASSET_MANIFEST_INVALID',
          `${fileLabel}: schemaVersion must equal ${ASSET_SCHEMA_VERSION}.`,
          { environment: envName, file: fileLabel },
        ),
      );
      continue;
    }

    const expectedFingerprint = networkFingerprint(NETWORK_PASSPHRASES[envName]);
    if (
      manifest.environment !== envName ||
      manifest.network !== envName ||
      manifest.networkPassphrase !== NETWORK_PASSPHRASES[envName] ||
      manifest.networkFingerprint !== expectedFingerprint
    ) {
      issues.push(
        makeIssue(
          'ASSET_NETWORK_MISMATCH',
          `${fileLabel}: network identity does not match environment "${envName}" (passphrase/fingerprint mismatch).`,
          { environment: envName, file: fileLabel },
        ),
      );
      continue;
    }

    const rootManifestPath = path.join(manifestsDir, `${envName}.json`);
    if (fs.existsSync(rootManifestPath)) {
      try {
        const rootManifest = readJsonFile(rootManifestPath);
        if (
          isPlainObject(rootManifest) &&
          (rootManifest.networkPassphrase !== manifest.networkPassphrase ||
            rootManifest.networkFingerprint !== manifest.networkFingerprint)
        ) {
          issues.push(
            makeIssue(
              'ASSET_NETWORK_MISMATCH',
              `${fileLabel}: network identity disagrees with ${toPosixRel(rootManifestPath)}.`,
              { environment: envName, file: fileLabel },
            ),
          );
        }
      } catch {
        // Root manifest syntax errors are reported by validateManifests().
      }
    }

    if (!isPlainObject(manifest.assets) || Object.keys(manifest.assets).length === 0) {
      issues.push(
        makeIssue('ASSET_MANIFEST_INVALID', `${fileLabel}: missing non-empty assets object.`, {
          environment: envName,
          file: fileLabel,
          field: 'assets',
        }),
      );
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(manifest.assets, 'native')) {
      issues.push(
        makeIssue('ASSET_NATIVE_MISSING', `${fileLabel}: assets must include the canonical "native" entry.`, {
          environment: envName,
          file: fileLabel,
        }),
      );
    }

    const seenCodes = new Map();
    for (const [assetId, entry] of Object.entries(manifest.assets)) {
      if (!isPlainObject(entry)) {
        issues.push(
          makeIssue('ASSET_MANIFEST_INVALID', `${fileLabel}: assets["${assetId}"] must be an object.`, {
            environment: envName,
            file: fileLabel,
            assetId,
          }),
        );
        continue;
      }
      if (entry.assetId !== assetId) {
        issues.push(
          makeIssue('ASSET_ID_MISMATCH', `${fileLabel}: assets["${assetId}"].assetId must equal its key.`, {
            environment: envName,
            file: fileLabel,
            assetId,
          }),
        );
      }
      const kind = entry.kind;
      if (!ASSET_KINDS.has(kind)) {
        issues.push(
          makeIssue('ASSET_MANIFEST_INVALID', `${fileLabel}: assets["${assetId}"].kind is invalid.`, {
            environment: envName,
            file: fileLabel,
            assetId,
          }),
        );
        continue;
      }
      if (typeof entry.code !== 'string' || !ASSET_CODE_REGEX.test(entry.code)) {
        issues.push(
          makeIssue(
            'ASSET_MANIFEST_INVALID',
            `${fileLabel}: assets["${assetId}"].code must be 1-12 uppercase alphanumeric characters.`,
            { environment: envName, file: fileLabel, assetId },
          ),
        );
      }
      if (!Number.isInteger(entry.decimals) || entry.decimals < 0 || entry.decimals > 18) {
        issues.push(
          makeIssue(
            'ASSET_MANIFEST_INVALID',
            `${fileLabel}: assets["${assetId}"].decimals must be an integer between 0 and 18.`,
            { environment: envName, file: fileLabel, assetId },
          ),
        );
      }

      if (kind === 'native') {
        if (
          assetId !== 'native' ||
          entry.code !== 'XLM' ||
          entry.issuer !== null ||
          entry.contractId !== null
        ) {
          issues.push(
            makeIssue(
              'INVALID_ASSET_ENTRY',
              `${fileLabel}: assets["${assetId}"] native entry must use key "native", code "XLM", and null issuer/contractId.`,
              { environment: envName, file: fileLabel, assetId },
            ),
          );
        }
      } else if (kind === 'classic') {
        if (typeof entry.issuer !== 'string' || !isValidAccountId(entry.issuer)) {
          issues.push(
            makeIssue(
              'INVALID_ASSET_ISSUER',
              `${fileLabel}: assets["${assetId}"].issuer must be a checksummed 56-character Stellar account ID (G...).`,
              { environment: envName, file: fileLabel, assetId },
            ),
          );
        } else if (assetId !== `${entry.code}:${entry.issuer}`) {
          issues.push(
            makeIssue(
              'INVALID_ASSET_ID',
              `${fileLabel}: classic asset key "${assetId}" must equal "CODE:ISSUER".`,
              { environment: envName, file: fileLabel, assetId },
            ),
          );
        }
        if (entry.contractId !== null && !isValidContractId(entry.contractId)) {
          issues.push(
            makeIssue(
              'INVALID_ASSET_CONTRACT_ID',
              `${fileLabel}: assets["${assetId}"].contractId must be null or a checksummed 56-character Soroban contract ID (C...).`,
              { environment: envName, file: fileLabel, assetId },
            ),
          );
        }
      } else {
        if (!isValidContractId(assetId)) {
          issues.push(
            makeIssue(
              'INVALID_ASSET_CONTRACT_ID',
              `${fileLabel}: contract asset key "${assetId}" must be a checksummed 56-character Soroban contract ID (C...).`,
              { environment: envName, file: fileLabel, assetId },
            ),
          );
        }
        if (entry.contractId !== assetId || entry.issuer !== null) {
          issues.push(
            makeIssue(
              'INVALID_ASSET_ENTRY',
              `${fileLabel}: contract asset "${assetId}" must set contractId to its key and issuer to null.`,
              { environment: envName, file: fileLabel, assetId },
            ),
          );
        }
      }

      const expectedSourceKind = CANONICAL_SOURCE_KIND_BY_ASSET_KIND[kind];
      const source = entry.canonicalSource;
      if (
        !isPlainObject(source) ||
        source.kind !== expectedSourceKind ||
        typeof source.reference !== 'string' ||
        source.reference.trim().length === 0
      ) {
        issues.push(
          makeIssue(
            'ASSET_SOURCE_INVALID',
            `${fileLabel}: assets["${assetId}"].canonicalSource must declare kind "${expectedSourceKind}" with a non-empty reference.`,
            { environment: envName, file: fileLabel, assetId },
          ),
        );
      }

      validateAssetReview(envName, assetId, entry, issues, fileLabel);

      if (kind !== 'native') {
        const codeKey = `${kind}:${entry.code}`;
        if (seenCodes.has(codeKey)) {
          issues.push(
            makeIssue(
              'DUPLICATE_ASSET_CODE',
              `${fileLabel}: assets "${seenCodes.get(codeKey)}" and "${assetId}" share code "${entry.code}" (${kind}); only one canonical issuer or contract per asset code is allowed per network.`,
              { environment: envName, file: fileLabel, assetId },
            ),
          );
        } else {
          seenCodes.set(codeKey, assetId);
        }
      }

      const identifiers = new Set();
      if (typeof entry.issuer === 'string') identifiers.add(entry.issuer);
      if (typeof entry.contractId === 'string') identifiers.add(entry.contractId);
      if (kind === 'classic') identifiers.add(assetId);
      const targetMap = envName === 'mainnet' ? mainnetIdentifiers : nonMainnetIdentifiers;
      for (const identifier of identifiers) {
        if (!targetMap.has(identifier)) {
          targetMap.set(identifier, { environment: envName, assetId });
        }
      }

      checkedAssets.push({
        environment: envName,
        assetId,
        code: typeof entry.code === 'string' ? entry.code : null,
        kind,
        reviewStatus: isPlainObject(entry.review) ? (entry.review.status ?? null) : null,
      });
    }

    checkedEnvironments.push({
      environment: envName,
      networkFingerprint: manifest.networkFingerprint,
      assetCount: Object.keys(manifest.assets).length,
    });
  }

  // Cross-network contamination: testnet/non-mainnet identifiers must never appear on mainnet.
  for (const [identifier, mainnetEntry] of mainnetIdentifiers) {
    const nonMainnetEntry = nonMainnetIdentifiers.get(identifier);
    if (!nonMainnetEntry) continue;
    issues.push(
      makeIssue(
        'MAINNET_TESTNET_CONTAMINATION',
        `Mainnet asset "${mainnetEntry.assetId}" reuses identifier "${identifier}" pinned on ${nonMainnetEntry.environment}. Testnet values must never be accepted as production assets.`,
        {
          environment: 'mainnet',
          assetId: mainnetEntry.assetId,
          identifier,
          conflictingEnvironment: nonMainnetEntry.environment,
        },
      ),
    );
  }

  // A mainnet asset contract must not equal a contract pinned on a non-mainnet environment.
  for (const envName of SUPPORTED_ENVIRONMENTS) {
    if (envName === 'mainnet') continue;
    const rootPath = path.join(manifestsDir, `${envName}.json`);
    if (!fs.existsSync(rootPath)) continue;
    try {
      const rootManifest = readJsonFile(rootPath);
      if (!isPlainObject(rootManifest) || !isPlainObject(rootManifest.contracts)) continue;
      for (const entry of Object.values(rootManifest.contracts)) {
        if (!isPlainObject(entry) || typeof entry.contractId !== 'string') continue;
        const mainnetEntry = mainnetIdentifiers.get(entry.contractId);
        if (!mainnetEntry) continue;
        issues.push(
          makeIssue(
            'MAINNET_TESTNET_CONTAMINATION',
            `Mainnet asset "${mainnetEntry.assetId}" reuses contract ID "${entry.contractId}" pinned on ${envName}. Testnet contract values must never be accepted as production assets.`,
            {
              environment: 'mainnet',
              assetId: mainnetEntry.assetId,
              identifier: entry.contractId,
              conflictingEnvironment: envName,
            },
          ),
        );
      }
    } catch {
      // Root manifest syntax errors are reported by validateManifests().
    }
  }

  return { valid: issues.length === 0, issues, checkedAssets, checkedEnvironments };
}

/**
 * Resolves a canonical asset from the environment-specific asset manifest.
 * Fails closed on unsupported environments, unknown/malformed identifiers,
 * invalid manifests, and unreviewed entries; never falls back to another network.
 */
export function resolveAsset(environment, assetId = 'native', { manifestsDir = DEFAULT_MANIFESTS_DIR } = {}) {
  if (!ASSET_ENVIRONMENTS.includes(environment)) {
    throw new ManifestError(
      'UNSUPPORTED_ASSET_ENVIRONMENT',
      `Unsupported asset environment "${environment}". Expected one of: ${ASSET_ENVIRONMENTS.join(', ')}. Resolution never falls back to testnet.`,
      { environment },
    );
  }
  if (typeof assetId !== 'string' || assetId.trim().length === 0) {
    throw new ManifestError(
      'INVALID_ASSET_ID',
      'Asset identifier must be a non-empty canonical id ("native", "CODE:ISSUER", or "C...").',
    );
  }
  const manifestPath = path.join(manifestsDir, 'assets', `${environment}.json`);
  if (!fs.existsSync(manifestPath)) {
    throw new ManifestError('ASSET_MANIFEST_NOT_FOUND', `Missing asset manifest for "${environment}".`, {
      environment,
    });
  }
  const validation = validateAssetManifests({ manifestsDir });
  const envIssues = validation.issues.filter((issue) => issue.environment === environment);
  if (envIssues.length > 0) {
    throw new ManifestError(
      'ASSET_MANIFEST_INVALID',
      `Asset manifest for "${environment}" failed validation.`,
      { environment, issueCodes: envIssues.map((issue) => issue.code) },
    );
  }
  const manifest = readJsonFile(manifestPath);
  if (!Object.prototype.hasOwnProperty.call(manifest.assets, assetId)) {
    throw new ManifestError(
      'ASSET_NOT_FOUND',
      `Asset "${assetId}" is not pinned in the ${environment} asset manifest.`,
      { environment, assetId },
    );
  }
  const entry = manifest.assets[assetId];
  return { environment, assetId, ...entry };
}

/**
 * Strips surrounding single/double YAML quotes from a scalar value.
 */
function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Reads `services.<serviceName>.environment.SOROBAN_CONTRACT_ID` from docker-compose.yml.
 * Supports both mapping form (`KEY: value`) and list form (`- KEY=value`), unquoted or quoted.
 */
export function extractComposeServiceContractId(composeContent, serviceName) {
  const lines = composeContent.split(/\r?\n/);
  let inServices = false;
  let servicesIndent = -1;
  let inService = false;
  let serviceIndent = -1;
  let inEnv = false;
  let envIndent = -1;

  for (const line of lines) {
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
    const indent = line.match(/^\s*/)[0].length;
    const trimmed = line.trim();

    if (!inServices) {
      if (trimmed === 'services:') {
        inServices = true;
        servicesIndent = indent;
      }
      continue;
    }

    if (indent <= servicesIndent) {
      inServices = false;
      inService = false;
      inEnv = false;
      continue;
    }

    if (inService && indent <= serviceIndent) {
      inService = false;
      inEnv = false;
    }

    if (!inService) {
      if (trimmed === `${serviceName}:`) {
        inService = true;
        serviceIndent = indent;
      }
      continue;
    }

    if (inEnv && indent <= envIndent) {
      inEnv = false;
    }

    if (!inEnv) {
      if (trimmed === 'environment:') {
        inEnv = true;
        envIndent = indent;
      }
      continue;
    }

    // Mapping entry: SOROBAN_CONTRACT_ID: ...
    const mapMatch = trimmed.match(/^SOROBAN_CONTRACT_ID\s*:\s*(.+)$/);
    if (mapMatch) {
      const scalar = unquoteYamlScalar(mapMatch[1].replace(/\s+#.*$/, ''));
      const defaultMatch = scalar.match(/^\$\{SOROBAN_CONTRACT_ID:-(.*)\}$/);
      return {
        found: true,
        raw: scalar,
        defaultValue: defaultMatch ? defaultMatch[1] : scalar,
      };
    }

    // Sequence entry: - SOROBAN_CONTRACT_ID=...
    const listMatch = trimmed.match(/^-\s*(.+)$/);
    if (listMatch) {
      const item = unquoteYamlScalar(listMatch[1].replace(/\s+#.*$/, ''));
      const kvMatch = item.match(/^SOROBAN_CONTRACT_ID=(.*)$/);
      if (kvMatch) {
        const val = kvMatch[1];
        const defaultMatch = val.match(/^\$\{SOROBAN_CONTRACT_ID:-(.*)\}$/);
        return {
          found: true,
          raw: val,
          defaultValue: defaultMatch ? defaultMatch[1] : val,
        };
      }
    }
  }

  return { found: false, raw: null, defaultValue: null };
}

/**
 * Checks that repository clients and compose configs do not drift from the pinned
 * testnet registry contract ID in config/networks/testnet.json.
 */
export function validateClientDrift(expectedTestnetRegistryId, issues = [], repoRoot = REPO_ROOT) {
  const checked = [];
  if (!expectedTestnetRegistryId) {
    return checked;
  }

  const checks = [
    {
      relPath: 'docker-compose.yml',
      label: 'docker-compose backend & indexer SOROBAN_CONTRACT_ID defaults',
      inspect(content) {
        const trackedServices = ['backend', 'indexer'];
        const mismatches = [];
        const missing = [];
        for (const svc of trackedServices) {
          const entry = extractComposeServiceContractId(content, svc);
          if (!entry.found) {
            missing.push(svc);
          } else if (entry.defaultValue !== expectedTestnetRegistryId) {
            mismatches.push(`${svc}=${entry.defaultValue}`);
          }
        }
        if (missing.length > 0 || mismatches.length > 0) {
          const parts = [];
          if (missing.length > 0) parts.push(`missing [${missing.join(', ')}]`);
          if (mismatches.length > 0) parts.push(`mismatch [${mismatches.join(', ')}]`);
          return { ok: false, observed: parts.join('; ') };
        }
        return { ok: true, observed: `${trackedServices.length} matching service default(s)` };
      },
    },
    {
      relPath: 'backend/.env.example',
      label: 'backend .env.example SOROBAN_CONTRACT_ID',
      inspect(content) {
        const match = content.match(/^SOROBAN_CONTRACT_ID=([A-Z0-9]+)\s*$/m);
        if (!match) return { ok: false, observed: 'missing' };
        return { ok: match[1] === expectedTestnetRegistryId, observed: match[1] };
      },
    },
    {
      relPath: 'frontend/.env.example',
      label: 'frontend .env.example VITE_PACTUM_CONTRACT_ID',
      inspect(content) {
        const match = content.match(/^VITE_PACTUM_CONTRACT_ID=([A-Z0-9]+)\s*$/m);
        if (!match) return { ok: false, observed: 'missing' };
        return { ok: match[1] === expectedTestnetRegistryId, observed: match[1] };
      },
    },
    {
      relPath: 'sdk/js/src/networks.ts',
      label: '@pactum/sdk DEFAULT_CONTRACT_ID',
      inspect(content) {
        const importsTestnetManifest = content.includes('config/networks/testnet.json');
        const derivesRegistryId =
          /DEPLOYMENT_MANIFESTS\.testnet\.contracts\.registry\??\.contractId/.test(content) ||
          /testnetManifest\.contracts\.registry\??\.contractId/.test(content);
        const exportsDefaultId =
          /export const DEFAULT_CONTRACT_ID(?::\s*string)?\s*=\s*(?:pinnedTestnetRegistryId|testnetManifest\.contracts\.registry\??\.contractId)/.test(
            content,
          );
        if (importsTestnetManifest && derivesRegistryId && exportsDefaultId) {
          return { ok: true, observed: 'derived from config/networks/testnet.json' };
        }
        const match = content.match(
          /export const DEFAULT_CONTRACT_ID(?::\s*string)?\s*=\s*'([A-Z0-9]+)'/,
        );
        if (!match) return { ok: false, observed: 'missing' };
        return { ok: match[1] === expectedTestnetRegistryId, observed: match[1] };
      },
    },
    {
      relPath: 'frontend/src/lib/soroban.ts',
      label: 'frontend host DEFAULT_CONTRACT_ID',
      inspect(content) {
        const match = content.match(/export const DEFAULT_CONTRACT_ID\s*=\s*'([A-Z0-9]+)'/);
        if (!match) return { ok: false, observed: 'missing' };
        return { ok: match[1] === expectedTestnetRegistryId, observed: match[1] };
      },
    },
    {
      relPath: 'frontend-dashboard-remote/src/lib/soroban.ts',
      label: 'dashboard remote DEFAULT_CONTRACT_ID',
      inspect(content) {
        const match = content.match(/export const DEFAULT_CONTRACT_ID\s*=\s*'([A-Z0-9]+)'/);
        if (!match) return { ok: false, observed: 'missing' };
        return { ok: match[1] === expectedTestnetRegistryId, observed: match[1] };
      },
    },
    {
      relPath: 'frontend-wizard-remote/src/lib/soroban.ts',
      label: 'wizard remote DEFAULT_CONTRACT_ID',
      inspect(content) {
        const match = content.match(/export const DEFAULT_CONTRACT_ID\s*=\s*'([A-Z0-9]+)'/);
        if (!match) return { ok: false, observed: 'missing' };
        return { ok: match[1] === expectedTestnetRegistryId, observed: match[1] };
      },
    },
  ];

  for (const check of checks) {
    const absPath = path.join(repoRoot, check.relPath);
    if (!fs.existsSync(absPath)) {
      checked.push({ file: check.relPath, label: check.label, ok: true, skipped: true });
      continue;
    }
    const content = fs.readFileSync(absPath, 'utf8');
    const result = check.inspect(content);
    checked.push({
      file: check.relPath,
      label: check.label,
      ok: result.ok,
      observed: result.observed,
    });
    if (!result.ok) {
      issues.push(
        makeIssue(
          'CLIENT_MANIFEST_DRIFT',
          `${check.relPath}: ${check.label} drifted from config/networks/testnet.json (expected ${expectedTestnetRegistryId}, observed ${result.observed}).`,
          {
            file: check.relPath,
            expectedContractId: expectedTestnetRegistryId,
            observedContractId: result.observed,
          },
        ),
      );
    }
  }

  return checked;
}

/**
 * Deterministically selects a contract deployment record for an environment.
 * Fails closed on:
 * - unknown environments or contracts
 * - secret material or tampered network identity / RPC URL
 * - invalid Soroban StrKey contract IDs (including checksum mismatches)
 * - any unreviewed or mismatched mainnet contract ID (manifest or override)
 * - non-mainnet overrides that differ from the pin when verification expectations are requested
 *
 * Non-mainnet unverified overrides (without verification expectations) return
 * explicitly unverified provenance metadata so pinned proof is never attached
 * to an unverified address.
 */
export function resolveContractDeployment(
  environment,
  contractName = 'registry',
  options = {},
) {
  const {
    manifestsDir = DEFAULT_MANIFESTS_DIR,
    overrideContractId,
    expectedCodeHash,
    expectedAbiVersion,
    requireSignedOff = false,
  } = options;

  if (!SUPPORTED_ENVIRONMENTS.includes(environment)) {
    throw new ManifestError(
      'UNKNOWN_ENVIRONMENT',
      `Unsupported environment "${String(environment)}". Expected one of: ${SUPPORTED_ENVIRONMENTS.join(', ')}.`,
      { environment },
    );
  }

  const manifestPath = path.join(manifestsDir, `${environment}.json`);
  const fileLabel = toPosixRel(manifestPath);
  if (!fs.existsSync(manifestPath)) {
    throw new ManifestError(
      'MANIFEST_NOT_FOUND',
      `Environment manifest not found for "${environment}" at ${fileLabel}.`,
      { environment, file: fileLabel },
    );
  }

  const manifest = readJsonFile(manifestPath);

  const secretIssues = scanForSecrets(manifest, fileLabel);
  if (secretIssues.length > 0) {
    throw new ManifestError(secretIssues[0].code, secretIssues[0].message, {
      environment,
      file: fileLabel,
    });
  }

  const identityIssues = [];
  validateNetworkIdentity(manifest, environment, fileLabel, identityIssues);
  if (identityIssues.length > 0) {
    const first = identityIssues[0];
    throw new ManifestError(first.code, first.message, {
      environment,
      file: fileLabel,
    });
  }

  const entry = isPlainObject(manifest.contracts) ? manifest.contracts[contractName] : undefined;
  if (!isPlainObject(entry)) {
    throw new ManifestError(
      'UNKNOWN_CONTRACT',
      `Contract "${contractName}" is not declared in ${environment} manifest.`,
      { environment, contract: contractName },
    );
  }

  const reviewIssues = [];
  validateArtifactReview(environment, contractName, entry, reviewIssues, fileLabel);
  if (reviewIssues.length > 0) {
    const first = reviewIssues[0];
    throw new ManifestError(first.code, first.message, {
      environment,
      contract: contractName,
    });
  }

  if (entry.contractId !== null && !isValidContractId(entry.contractId)) {
    throw new ManifestError(
      'INVALID_CONTRACT_ID',
      `Invalid pinned Soroban contract ID for "${contractName}" on "${environment}". Expected a checksummed 56-character C... StrKey.`,
      { environment, contract: contractName },
    );
  }

  if (overrideContractId !== undefined && !isValidContractId(overrideContractId)) {
    throw new ManifestError(
      'INVALID_CONTRACT_ID',
      `Invalid Soroban contract ID override for "${contractName}" on "${environment}". Expected a checksummed 56-character C... StrKey.`,
      { environment, contract: contractName },
    );
  }

  const signedOff = isCompleteArtifactReview(entry);

  // Mainnet fails closed unless a signed-off pinned contractId exists AND any override matches it.
  if (environment === 'mainnet') {
    if (!entry.contractId || !signedOff) {
      throw new ManifestError(
        entry.contractId ? 'MAINNET_CONTRACT_UNREVIEWED' : 'CONTRACT_NOT_DEPLOYED',
        'Mainnet contract IDs are excluded until artifact review is signed off with a verified sha256 codeHash and evidence.',
        {
          environment,
          contract: contractName,
          reviewStatus: entry.artifactReview?.status ?? 'pending',
        },
      );
    }
    if (overrideContractId !== undefined && overrideContractId !== entry.contractId) {
      throw new ManifestError(
        'OVERRIDE_MISMATCH',
        `Mainnet override for "${contractName}" does not match the signed-off pinned contractId in config/networks/mainnet.json.`,
        { environment, contract: contractName },
      );
    }
  }

  const hasOverride = overrideContractId !== undefined;
  const overrideMatchesPin = hasOverride && entry.contractId !== null && overrideContractId === entry.contractId;
  const isUnverifiedOverride = hasOverride && !overrideMatchesPin;
  const hasExpectations = Boolean(requireSignedOff || expectedCodeHash || expectedAbiVersion);

  // Never satisfy verification expectations using a manifest entry for a different address.
  if (isUnverifiedOverride) {
    if (hasExpectations) {
      throw new ManifestError(
        'OVERRIDE_UNVERIFIED',
        `Override contract ID for "${contractName}" on "${environment}" is not covered by the pinned manifest entry, so verification expectations cannot be satisfied.`,
        { environment, contract: contractName },
      );
    }

    return {
      environment: manifest.environment,
      network: manifest.network,
      networkPassphrase: manifest.networkPassphrase,
      networkFingerprint: manifest.networkFingerprint,
      rpcUrl: manifest.rpcUrl,
      contract: contractName,
      contractId: overrideContractId,
      source: 'override',
      manifestVerified: false,
      crate: entry.crate,
      crateVersion: null,
      codeHash: null,
      abiVersion: null,
      abiHash: null,
      abiManifest: null,
      storageSchemaVersion: null,
      artifactReview: {
        status: 'unverified',
        signedOff: false,
        reviewedBy: null,
        reviewedAt: null,
      },
    };
  }

  if (requireSignedOff && !signedOff) {
    throw new ManifestError(
      'ARTIFACT_REVIEW_REQUIRED',
      `Contract "${contractName}" on "${environment}" requires a signed-off artifact review with a pinned codeHash.`,
      { environment, contract: contractName, reviewStatus: entry.artifactReview?.status ?? 'missing' },
    );
  }

  if (expectedAbiVersion && entry.abiVersion !== expectedAbiVersion) {
    throw new ManifestError(
      'ABI_VERSION_MISMATCH',
      `Contract "${contractName}" on "${environment}" has abiVersion "${entry.abiVersion}", expected "${expectedAbiVersion}".`,
      { environment, contract: contractName, expectedAbiVersion, actualAbiVersion: entry.abiVersion },
    );
  }

  if (expectedCodeHash && entry.codeHash !== expectedCodeHash) {
    throw new ManifestError(
      'CODE_HASH_MISMATCH',
      `Contract "${contractName}" on "${environment}" codeHash mismatch (expected ${expectedCodeHash}, actual ${entry.codeHash ?? 'null'}).`,
      { environment, contract: contractName, expectedCodeHash, actualCodeHash: entry.codeHash },
    );
  }

  const effectiveContractId = overrideContractId ?? entry.contractId;
  if (!effectiveContractId) {
    throw new ManifestError(
      'CONTRACT_NOT_DEPLOYED',
      `No contractId is pinned for "${contractName}" on "${environment}". Pass an explicit override or update config/networks/${environment}.json.`,
      {
        environment,
        contract: contractName,
        reviewStatus: entry.artifactReview?.status ?? 'pending',
      },
    );
  }

  return {
    environment: manifest.environment,
    network: manifest.network,
    networkPassphrase: manifest.networkPassphrase,
    networkFingerprint: manifest.networkFingerprint,
    rpcUrl: manifest.rpcUrl,
    contract: contractName,
    contractId: effectiveContractId,
    source: 'manifest',
    manifestVerified: signedOff,
    crate: entry.crate,
    crateVersion: entry.crateVersion,
    codeHash: entry.codeHash,
    abiVersion: entry.abiVersion,
    abiHash: entry.abiHash,
    abiManifest: entry.abiManifest,
    storageSchemaVersion: entry.storageSchemaVersion ?? null,
    artifactReview: {
      status: entry.artifactReview.status,
      signedOff: entry.artifactReview.signedOff,
      reviewedBy: entry.artifactReview.reviewedBy ?? null,
      reviewedAt: entry.artifactReview.reviewedAt ?? null,
    },
  };
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  if (!command || !COMMAND_FLAG_SPECS[command]) {
    return { command, flags: {} };
  }

  const spec = COMMAND_FLAG_SPECS[command];
  const flags = {};

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('--')) {
      throw new ManifestError('USAGE_ERROR', `Unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2);
    if (spec.boolean.has(key)) {
      flags[key] = true;
      continue;
    }
    if (spec.value.has(key)) {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new ManifestError('USAGE_ERROR', `Flag --${key} requires a value.`);
      }
      flags[key] = value;
      i += 1;
      continue;
    }
    throw new ManifestError('USAGE_ERROR', `Unknown or unsupported flag "--${key}" for command "${command}".`);
  }
  return { command, flags };
}

export function runCli(argv = process.argv.slice(2)) {
  try {
    const { command, flags } = parseCliArgs(argv);

    if (!command || !COMMAND_FLAG_SPECS[command]) {
      console.error(
        'Usage:\n' +
          '  node config/networks/validate.mjs check [--abi-only] [--manifests-dir <dir>] [--skip-client-drift] [--json]\n' +
          '  node config/networks/validate.mjs generate-abi [--manifests-dir <dir>] [--json]\n' +
          '  node config/networks/validate.mjs select --env <env> [--contract <name>] [--override-contract-id <id>] [--require-signed-off] [--expected-abi-version <v>] [--expected-code-hash <hash>] [--manifests-dir <dir>] [--json]',
      );
      return 2;
    }

    const manifestsDir = flags['manifests-dir']
      ? path.resolve(flags['manifests-dir'])
      : DEFAULT_MANIFESTS_DIR;

    if (command === 'generate-abi') {
      const results = generateAbiManifests({ manifestsDir });
      if (flags.json) {
        console.log(JSON.stringify({ ok: true, generated: results }, null, 2));
      } else {
        console.log(`Generated/verified ${results.length} ABI manifest(s):`);
        for (const r of results) {
          console.log(
            `  - ${r.contract}: v${r.abiVersion} (${r.methodCount} methods, ${r.typeCount} types, ${r.errorCount} errors) ${r.abiHash}${r.changed ? ' [updated]' : ' [unchanged]'}`,
          );
        }
      }
      return 0;
    }

    if (command === 'select') {
      if (!flags.env) {
        throw new ManifestError(
          'USAGE_ERROR',
          'select requires --env <local|futurenet|testnet|mainnet>.',
        );
      }
      const selected = resolveContractDeployment(flags.env, flags.contract ?? 'registry', {
        manifestsDir,
        overrideContractId: flags['override-contract-id'],
        requireSignedOff: Boolean(flags['require-signed-off']),
        expectedAbiVersion: flags['expected-abi-version'],
        expectedCodeHash: flags['expected-code-hash'],
      });
      if (flags.json) {
        console.log(JSON.stringify({ ok: true, deployment: selected }, null, 2));
      } else {
        console.log(
          `Selected ${selected.contract} on ${selected.environment}: ${selected.contractId} (source=${selected.source}, verified=${selected.manifestVerified}, review=${selected.artifactReview.status})`,
        );
      }
      return 0;
    }

    // command === 'check'
    const result = validateManifests({
      manifestsDir,
      abiOnly: Boolean(flags['abi-only']),
      skipClientDrift: Boolean(flags['skip-client-drift']),
    });
    const assetResult = flags['abi-only']
      ? { valid: true, issues: [], checkedAssets: [], checkedEnvironments: [] }
      : validateAssetManifests({ manifestsDir });
    const combined = {
      ...result,
      valid: result.valid && assetResult.valid,
      issues: [...result.issues, ...assetResult.issues],
      checkedAssets: assetResult.checkedAssets,
      checkedAssetEnvironments: assetResult.checkedEnvironments,
    };

    if (flags.json) {
      console.log(JSON.stringify(combined, null, 2));
    } else if (combined.valid) {
      console.log(
        `OK: ${combined.checkedAbis.length} ABI manifest(s), ${combined.checkedEnvironments.length} environment manifest(s), ${combined.checkedAssets.length} asset entry(ies) across ${combined.checkedAssetEnvironments.length} asset manifest(s), ${combined.checkedClients.length} client config check(s) passed.`,
      );
    } else {
      console.error(`FAILED: ${combined.issues.length} manifest/ABI/asset issue(s) detected:`);
      for (const issue of combined.issues) {
        console.error(`  [${issue.code}] ${issue.message}`);
      }
    }
    return combined.valid ? 0 : 1;
  } catch (err) {
    const code = err instanceof ManifestError ? err.code : 'INTERNAL_ERROR';
    const message = err instanceof Error ? err.message : String(err);
    const isUsage = code === 'USAGE_ERROR';
    if (argv.includes('--json')) {
      console.error(JSON.stringify({ ok: false, error: { code, message } }, null, 2));
    } else {
      console.error(`ERROR [${code}]: ${message}`);
    }
    return isUsage ? 2 : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  // Use exitCode instead of process.exit so large stdout/stderr pipes drain cleanly.
  process.exitCode = runCli();
}
