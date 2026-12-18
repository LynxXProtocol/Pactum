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

export const SUPPORTED_ENVIRONMENTS = Object.freeze(['local', 'futurenet', 'testnet', 'mainnet']);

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

const CONTRACT_ID_REGEX = /^C[A-Z2-7]{55}$/;
const SECRET_KEY_REGEX = /\bS[A-Z2-7]{55}\b/;
const SHA256_DIGEST_REGEX = /^sha256:[0-9a-f]{64}$/;
const HEX64_REGEX = /^[0-9a-f]{64}$/;
const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ISO_DATE_OR_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?$/;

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

function readJsonFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    throw new ManifestError('MANIFEST_INVALID', `Failed to read/parse JSON at ${toPosixRel(filePath)}: ${err.message}`, {
      file: toPosixRel(filePath),
    });
  }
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
    throw new ManifestError('CARGO_NOT_FOUND', `Missing workspace Cargo.toml at ${toPosixRel(cargoPath)}.`, {
      file: toPosixRel(cargoPath),
    });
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
    throw new ManifestError('CARGO_NOT_FOUND', `Missing crate Cargo.toml at ${toPosixRel(cargoPath)}.`, {
      file: toPosixRel(cargoPath),
    });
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
      // Distinguish char literal from lifetime like 'a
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

function splitTopLevelParams(paramList) {
  const parts = [];
  let current = '';
  let angle = 0;
  let paren = 0;
  let bracket = 0;

  for (let i = 0; i < paramList.length; i += 1) {
    const ch = paramList[i];
    if (ch === '<') angle += 1;
    else if (ch === '>') angle = Math.max(0, angle - 1);
    else if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);

    if (ch === ',' && angle === 0 && paren === 0 && bracket === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function findMatchingBrace(text, openBraceIndex) {
  let depth = 0;
  for (let i = openBraceIndex; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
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

    const implStart = attrMatch.index + attrMatch[0].length + implMatch.index + implMatch[0].length - 1;
    const implEnd = findMatchingBrace(cleaned, implStart);
    if (implEnd === -1) continue;

    const body = cleaned.slice(implStart + 1, implEnd);

    // Scan only top-level items inside the impl block (depth === 0).
    let depth = 0;
    let i = 0;
    while (i < body.length) {
      if (depth === 0 && body.slice(i).startsWith('pub fn ')) {
        const fnHeaderMatch = body.slice(i).match(/^pub\s+fn\s+([A-Za-z0-9_]+)\s*\(/);
        if (fnHeaderMatch) {
          const name = fnHeaderMatch[1];
          const paramsOpen = i + fnHeaderMatch[0].length - 1;
          let pDepth = 0;
          let paramsClose = -1;
          for (let j = paramsOpen; j < body.length; j += 1) {
            if (body[j] === '(') pDepth += 1;
            else if (body[j] === ')') {
              pDepth -= 1;
              if (pDepth === 0) {
                paramsClose = j;
                break;
              }
            }
          }

          if (paramsClose !== -1) {
            const rawParams = body.slice(paramsOpen + 1, paramsClose);
            const afterParams = body.slice(paramsClose + 1);
            const braceIdx = afterParams.indexOf('{');
            const returnSegment = braceIdx >= 0 ? afterParams.slice(0, braceIdx) : '';
            const retMatch = returnSegment.match(/->\s*([\s\S]+)/);
            const returns = retMatch ? normalizeType(retMatch[1]) : '()';

            const params = [];
            for (const rawParam of splitTopLevelParams(rawParams)) {
              const colonIdx = rawParam.indexOf(':');
              if (colonIdx === -1) continue;
              const paramName = rawParam.slice(0, colonIdx).replace(/^mut\s+/, '').trim();
              const paramType = normalizeType(rawParam.slice(colonIdx + 1));
              // Soroban ABI omits the implicit host Env parameter.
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

function collectNonTestRsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'target' && entry.name !== '.git') {
        results.push(...collectNonTestRsFiles(full));
      }
    } else if (entry.name.endsWith('.rs')) {
      const lower = entry.name.toLowerCase();
      if (lower === 'test.rs' || lower.startsWith('test_')) continue;
      results.push(full);
    }
  }
  return results.sort();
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
  const errors = extractContractErrorsFromCrate(crateDir);

  const hashPayload = {
    contract: contractSpec.name,
    crate: cargoMeta.crate,
    abiVersion: contractSpec.abiVersion,
    sorobanSdkVersion: cargoMeta.sorobanSdkVersion,
    methods,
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
    errorCount: errors.length,
    methods,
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
      errorCount: abi.errorCount,
      changed: prev !== next,
    });
  }

  return written;
}

/**
 * Validates an artifactReview object and enforces mainnet / signed-off rules.
 */
function validateArtifactReview(environment, contractName, entry, issues, fileLabel) {
  const review = entry.artifactReview;
  const basePath = `contracts.${contractName}.artifactReview`;

  if (!review || typeof review !== 'object' || Array.isArray(review)) {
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
        `${fileLabel}: invalid ${basePath}.status "${String(review.status)}". Expected one of: ${[...ALLOWED_REVIEW_STATUSES].join(', ')}.`,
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

  const claimsApproved = review.signedOff === true || review.status === 'approved';
  const hasCompleteReview =
    review.signedOff === true &&
    review.status === 'approved' &&
    typeof entry.codeHash === 'string' &&
    SHA256_DIGEST_REGEX.test(entry.codeHash) &&
    typeof review.reviewedBy === 'string' &&
    review.reviewedBy.trim().length > 0 &&
    typeof review.reviewedAt === 'string' &&
    ISO_DATE_OR_TIMESTAMP_REGEX.test(review.reviewedAt) &&
    typeof review.evidence === 'string' &&
    review.evidence.trim().length > 0;

  if (claimsApproved && !hasCompleteReview) {
    issues.push(
      makeIssue(
        'INCOMPLETE_ARTIFACT_REVIEW',
        `${fileLabel}: ${contractName} marks artifact review approved/signed off without complete evidence (requires status="approved", signedOff=true, valid sha256 codeHash, reviewedBy, ISO reviewedAt, and evidence).`,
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
        { file: fileLabel, environment, contract: contractName, field: `contracts.${contractName}.contractId` },
      ),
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

    scanForSecrets(actualAbi, abiLabel, issues);

    const expectedCanonical = canonicalJson(expectedAbi);
    const actualCanonical = canonicalJson(actualAbi);
    if (actualAbi.abiHash !== expectedAbi.abiHash || actualCanonical !== expectedCanonical) {
      issues.push(
        makeIssue(
          'ABI_DRIFT',
          `ABI manifest drift detected for "${spec.name}" at ${abiLabel}: expected hash ${expectedAbi.abiHash}, found ${actualAbi.abiHash ?? 'missing'}. Run "npm run generate:abi" and update environment manifests if intended.`,
          {
            contract: spec.name,
            file: abiLabel,
            expectedAbiHash: expectedAbi.abiHash,
            actualAbiHash: actualAbi.abiHash ?? null,
          },
        ),
      );
    }

    checkedAbis.push({
      contract: spec.name,
      abiVersion: expectedAbi.abiVersion,
      abiHash: expectedAbi.abiHash,
      methodCount: expectedAbi.methodCount,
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

    scanForSecrets(manifest, fileLabel, issues);

    if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
      issues.push(
        makeIssue(
          'MANIFEST_SCHEMA_MISMATCH',
          `${fileLabel}: expected schemaVersion ${MANIFEST_SCHEMA_VERSION}, got ${String(manifest.schemaVersion)}.`,
          { environment: envName, file: fileLabel, field: 'schemaVersion' },
        ),
      );
    }

    if (manifest.environment !== envName || manifest.network !== envName) {
      issues.push(
        makeIssue(
          'MANIFEST_NETWORK_MISMATCH',
          `${fileLabel}: environment/network must both equal "${envName}".`,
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
    if (!HEX64_REGEX.test(String(manifest.networkFingerprint ?? '')) || manifest.networkFingerprint !== expectedFingerprint) {
      issues.push(
        makeIssue(
          'MANIFEST_NETWORK_MISMATCH',
          `${fileLabel}: networkFingerprint mismatch for "${envName}". Expected ${expectedFingerprint}.`,
          { environment: envName, file: fileLabel, field: 'networkFingerprint' },
        ),
      );
    }

    if (typeof manifest.rpcUrl !== 'string' || !manifest.rpcUrl.trim()) {
      issues.push(
        makeIssue('MANIFEST_INVALID', `${fileLabel}: rpcUrl must be a non-empty URL string.`, {
          environment: envName,
          file: fileLabel,
          field: 'rpcUrl',
        }),
      );
    } else if (envName !== 'local' && !manifest.rpcUrl.startsWith('https://')) {
      issues.push(
        makeIssue('MANIFEST_INVALID', `${fileLabel}: non-local rpcUrl must use https://.`, {
          environment: envName,
          file: fileLabel,
          field: 'rpcUrl',
        }),
      );
    } else if (envName === 'local' && !/^https?:\/\//.test(manifest.rpcUrl)) {
      issues.push(
        makeIssue('MANIFEST_INVALID', `${fileLabel}: local rpcUrl must use http:// or https://.`, {
          environment: envName,
          file: fileLabel,
          field: 'rpcUrl',
        }),
      );
    }

    if (!manifest.contracts || typeof manifest.contracts !== 'object' || Array.isArray(manifest.contracts)) {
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
      if (!entry || typeof entry !== 'object') {
        issues.push(
          makeIssue(
            'MANIFEST_INVALID',
            `${fileLabel}: missing contract entry "contracts.${spec.name}".`,
            { environment: envName, file: fileLabel, contract: spec.name },
          ),
        );
        continue;
      }

      if (entry.contractId !== null) {
        if (typeof entry.contractId !== 'string' || !CONTRACT_ID_REGEX.test(entry.contractId)) {
          issues.push(
            makeIssue(
              'INVALID_CONTRACT_ID',
              `${fileLabel}: contracts.${spec.name}.contractId must be null or a valid 56-character Soroban contract ID (C...).`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
      }

      if (entry.codeHash !== null) {
        if (typeof entry.codeHash !== 'string' || !SHA256_DIGEST_REGEX.test(entry.codeHash)) {
          issues.push(
            makeIssue(
              'INVALID_CODE_HASH',
              `${fileLabel}: contracts.${spec.name}.codeHash must be null or formatted as "sha256:<64-lowercase-hex>".`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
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
              `${fileLabel}: contracts.${spec.name}.crate is "${entry.crate}", expected "${expectedAbi.crate}".`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
        if (entry.crateVersion !== expectedAbi.crateVersion) {
          issues.push(
            makeIssue(
              'ABI_DRIFT',
              `${fileLabel}: contracts.${spec.name}.crateVersion is "${entry.crateVersion}", expected "${expectedAbi.crateVersion}".`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
        if (entry.abiVersion !== expectedAbi.abiVersion) {
          issues.push(
            makeIssue(
              'ABI_DRIFT',
              `${fileLabel}: contracts.${spec.name}.abiVersion is "${entry.abiVersion}", expected "${expectedAbi.abiVersion}".`,
              { environment: envName, file: fileLabel, contract: spec.name },
            ),
          );
        }
        if (entry.abiHash !== expectedAbi.abiHash) {
          issues.push(
            makeIssue(
              'ABI_DRIFT',
              `${fileLabel}: contracts.${spec.name}.abiHash drifted from contract source (manifest ${entry.abiHash}, source ${expectedAbi.abiHash}).`,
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
        .filter(([, entry]) => entry && entry.contractId !== null)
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
      label: 'docker-compose SOROBAN_CONTRACT_ID defaults',
      inspect(content) {
        const matches = [...content.matchAll(/SOROBAN_CONTRACT_ID:\s*\$\{SOROBAN_CONTRACT_ID:-([A-Z0-9]+)\}/g)].map(
          (m) => m[1],
        );
        if (matches.length === 0) {
          return { ok: false, observed: 'missing default', reason: 'No SOROBAN_CONTRACT_ID default found.' };
        }
        const mismatched = matches.filter((id) => id !== expectedTestnetRegistryId);
        if (mismatched.length > 0) {
          return {
            ok: false,
            observed: mismatched.join(', '),
            reason: `Found ${mismatched.length} mismatched SOROBAN_CONTRACT_ID default(s).`,
          };
        }
        return { ok: true, observed: `${matches.length} matching default(s)` };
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
        const match = content.match(/export const DEFAULT_CONTRACT_ID(?::\s*string)?\s*=\s*'([A-Z0-9]+)'/);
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
    checked.push({ file: check.relPath, label: check.label, ok: result.ok, observed: result.observed });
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
 * Fails closed on unknown environments/contracts, unreviewed mainnet IDs,
 * missing contract IDs, codeHash mismatches, or abiVersion mismatches.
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
  if (!fs.existsSync(manifestPath)) {
    throw new ManifestError(
      'MANIFEST_NOT_FOUND',
      `Environment manifest not found for "${environment}" at ${toPosixRel(manifestPath)}.`,
      { environment, file: toPosixRel(manifestPath) },
    );
  }

  const manifest = readJsonFile(manifestPath);
  const entry = manifest.contracts?.[contractName];
  if (!entry) {
    throw new ManifestError(
      'UNKNOWN_CONTRACT',
      `Contract "${contractName}" is not declared in ${environment} manifest.`,
      { environment, contract: contractName },
    );
  }

  const reviewIssues = [];
  validateArtifactReview(environment, contractName, entry, reviewIssues, toPosixRel(manifestPath));
  if (reviewIssues.length > 0) {
    const first = reviewIssues[0];
    throw new ManifestError(first.code, first.message, {
      environment,
      contract: contractName,
    });
  }

  if (requireSignedOff) {
    const review = entry.artifactReview;
    if (review?.signedOff !== true || review?.status !== 'approved' || !entry.codeHash) {
      throw new ManifestError(
        'ARTIFACT_REVIEW_REQUIRED',
        `Contract "${contractName}" on "${environment}" requires a signed-off artifact review with a pinned codeHash.`,
        { environment, contract: contractName, reviewStatus: review?.status ?? 'missing' },
      );
    }
  }

  if (expectedAbiVersion && entry.abiVersion !== expectedAbiVersion) {
    throw new ManifestError(
      'ABI_VERSION_MISMATCH',
      `Contract "${contractName}" on "${environment}" has abiVersion "${entry.abiVersion}", expected "${expectedAbiVersion}".`,
      { environment, contract: contractName, expectedAbiVersion, actualAbiVersion: entry.abiVersion },
    );
  }

  if (expectedCodeHash) {
    if (!entry.codeHash || entry.codeHash !== expectedCodeHash) {
      throw new ManifestError(
        'CODE_HASH_MISMATCH',
        `Contract "${contractName}" on "${environment}" codeHash mismatch (expected ${expectedCodeHash}, actual ${entry.codeHash ?? 'null'}).`,
        { environment, contract: contractName, expectedCodeHash, actualCodeHash: entry.codeHash },
      );
    }
  }

  const effectiveContractId = overrideContractId ?? entry.contractId;
  if (!effectiveContractId) {
    const reason =
      environment === 'mainnet'
        ? 'Mainnet contract IDs are excluded until artifact review is signed off.'
        : `No contractId is pinned for "${contractName}" on "${environment}". Pass an explicit override or update config/networks/${environment}.json.`;
    throw new ManifestError('CONTRACT_NOT_DEPLOYED', reason, {
      environment,
      contract: contractName,
      reviewStatus: entry.artifactReview?.status ?? 'pending',
    });
  }

  if (!CONTRACT_ID_REGEX.test(effectiveContractId)) {
    throw new ManifestError(
      'INVALID_CONTRACT_ID',
      `Invalid Soroban contract ID for "${contractName}" on "${environment}". Expected 56-character C... StrKey.`,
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
    contractId: effectiveContractId,
    source: overrideContractId ? 'override' : 'manifest',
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
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('--')) {
      throw new ManifestError('USAGE_ERROR', `Unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2);
    if (['json', 'abi-only', 'skip-client-drift', 'require-signed-off'].includes(key)) {
      flags[key] = true;
      continue;
    }
    const value = rest[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new ManifestError('USAGE_ERROR', `Flag --${key} requires a value.`);
    }
    flags[key] = value;
    i += 1;
  }
  return { command, flags };
}

export function runCli(argv = process.argv.slice(2)) {
  try {
    const { command, flags } = parseCliArgs(argv);

    if (!command || !['check', 'generate-abi', 'select'].includes(command)) {
      console.error(
        'Usage:\n' +
          '  node config/networks/validate.mjs check [--abi-only] [--manifests-dir <dir>] [--skip-client-drift] [--json]\n' +
          '  node config/networks/validate.mjs generate-abi [--manifests-dir <dir>] [--json]\n' +
          '  node config/networks/validate.mjs select --env <env> --contract <name> [--require-signed-off] [--expected-abi-version <v>] [--expected-code-hash <hash>] [--json]',
      );
      return 2;
    }

    const manifestsDir = flags['manifests-dir'] ? path.resolve(flags['manifests-dir']) : DEFAULT_MANIFESTS_DIR;

    if (command === 'generate-abi') {
      const results = generateAbiManifests({ manifestsDir });
      if (flags.json) {
        console.log(JSON.stringify({ ok: true, generated: results }, null, 2));
      } else {
        console.log(`Generated/verified ${results.length} ABI manifest(s):`);
        for (const r of results) {
          console.log(
            `  - ${r.contract}: v${r.abiVersion} (${r.methodCount} methods, ${r.errorCount} errors) ${r.abiHash}${r.changed ? ' [updated]' : ' [unchanged]'}`,
          );
        }
      }
      return 0;
    }

    if (command === 'select') {
      if (!flags.env) {
        throw new ManifestError('USAGE_ERROR', 'select requires --env <local|futurenet|testnet|mainnet>.');
      }
      const selected = resolveContractDeployment(flags.env, flags.contract ?? 'registry', {
        manifestsDir,
        requireSignedOff: Boolean(flags['require-signed-off']),
        expectedAbiVersion: flags['expected-abi-version'],
        expectedCodeHash: flags['expected-code-hash'],
      });
      if (flags.json) {
        console.log(JSON.stringify({ ok: true, deployment: selected }, null, 2));
      } else {
        console.log(
          `Selected ${selected.contract} on ${selected.environment}: ${selected.contractId} (abi v${selected.abiVersion}, review=${selected.artifactReview.status})`,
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

    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.valid) {
      console.log(
        `OK: ${result.checkedAbis.length} ABI manifest(s), ${result.checkedEnvironments.length} environment manifest(s), ${result.checkedClients.length} client config check(s) passed.`,
      );
    } else {
      console.error(`FAILED: ${result.issues.length} manifest/ABI issue(s) detected:`);
      for (const issue of result.issues) {
        console.error(`  [${issue.code}] ${issue.message}`);
      }
    }
    return result.valid ? 0 : 1;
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

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename)
) {
  process.exit(runCli());
}
