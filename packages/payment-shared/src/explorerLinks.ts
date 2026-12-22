/**
 * Network-safe explorer link generation (PACT-067 / issue #371).
 *
 * Links are built only from trusted per-environment manifests
 * (`config/networks/<env>.json`) and identifiers that pass validation:
 * 64-hex transaction hashes, CRC16-checksummed `C...` contract addresses, and
 * CRC16-checksummed `G...` account addresses. Unknown networks, missing
 * explorer configuration, pending identifiers, and malformed values return a
 * non-link state so callers never render a fabricated explorer URL.
 */
import localManifest from '../../../config/networks/local.json';
import futurenetManifest from '../../../config/networks/futurenet.json';
import testnetManifest from '../../../config/networks/testnet.json';
import mainnetManifest from '../../../config/networks/mainnet.json';

export type ExplorerNetwork = 'local' | 'futurenet' | 'testnet' | 'mainnet';
export type ExplorerTarget = 'tx' | 'contract' | 'account';

export type ExplorerLinkResult =
  | {
      state: 'ready';
      url: string;
      network: ExplorerNetwork;
      target: ExplorerTarget;
      id: string;
    }
  | { state: 'pending'; message: string }
  | {
      state: 'unknown';
      reason: 'unknown-network' | 'explorer-unavailable' | 'invalid-identifier';
      message: string;
    };

interface TrustedNetworkManifest {
  environment: string;
  network: string;
  networkPassphrase: string;
  networkFingerprint: string;
  explorerBaseUrl: string | null;
}

const TRUSTED_NETWORK_MANIFESTS: Readonly<Record<ExplorerNetwork, TrustedNetworkManifest>> =
  Object.freeze({
    local: localManifest as TrustedNetworkManifest,
    futurenet: futurenetManifest as TrustedNetworkManifest,
    testnet: testnetManifest as TrustedNetworkManifest,
    mainnet: mainnetManifest as TrustedNetworkManifest,
  });

const EXPLORER_PATH_BY_NETWORK: Readonly<Record<ExplorerNetwork, string | null>> = Object.freeze({
  local: null,
  futurenet: '/explorer/futurenet',
  testnet: '/explorer/testnet',
  mainnet: '/explorer/public',
});

const NETWORK_DISPLAY_NAMES: Readonly<Record<ExplorerNetwork, string>> = Object.freeze({
  local: 'Stellar Local',
  futurenet: 'Stellar Futurenet',
  testnet: 'Stellar Testnet',
  mainnet: 'Stellar Mainnet',
});

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ACCOUNT_VERSION_BYTE = 6 << 3; // 48 ('G' StrKey prefix)
const CONTRACT_VERSION_BYTE = 2 << 3; // 16 ('C' StrKey prefix)
const TX_HASH_REGEX = /^[0-9a-f]{64}$/;

function decodeBase32(str: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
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
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) return null;
  return Uint8Array.from(out);
}

function crc16Xmodem(bytes: Uint8Array): number {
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

function isValidStrKey(value: unknown, prefix: string, versionByte: number): value is string {
  if (typeof value !== 'string' || value.length !== 56 || value[0] !== prefix) return false;
  const decoded = decodeBase32(value);
  if (!decoded || decoded.length !== 35 || decoded[0] !== versionByte) return false;
  const payload = decoded.subarray(0, 33);
  const expected = crc16Xmodem(payload);
  const actual = decoded[33] | (decoded[34] << 8);
  return expected === actual;
}

/** Validates and normalizes a 64-character hexadecimal transaction hash. */
export function validateTransactionHash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return TX_HASH_REGEX.test(normalized) ? normalized : null;
}

/** Validates a checksummed 56-character Stellar/Soroban contract address (`C...`). */
export function isValidContractAddress(value: unknown): value is string {
  return isValidStrKey(value, 'C', CONTRACT_VERSION_BYTE);
}

/** Validates a checksummed 56-character Stellar account address (`G...`). */
export function isValidAccountAddress(value: unknown): value is string {
  return isValidStrKey(value, 'G', ACCOUNT_VERSION_BYTE);
}

function isExplorerNetwork(network: unknown): network is ExplorerNetwork {
  return typeof network === 'string' && Object.prototype.hasOwnProperty.call(TRUSTED_NETWORK_MANIFESTS, network);
}

/** Resolves the trusted network manifest entry for a passphrase, if pinned. */
export function explorerNetworkFromPassphrase(
  passphrase: string | null | undefined,
): ExplorerNetwork | null {
  if (typeof passphrase !== 'string' || passphrase.length === 0) return null;
  for (const network of Object.keys(TRUSTED_NETWORK_MANIFESTS) as ExplorerNetwork[]) {
    if (TRUSTED_NETWORK_MANIFESTS[network].networkPassphrase === passphrase) {
      return network;
    }
  }
  return null;
}

/** Human-readable display name for a trusted network. */
export function explorerNetworkDisplayName(network: ExplorerNetwork): string {
  return NETWORK_DISPLAY_NAMES[network];
}

/**
 * Returns a trusted explorer base URL from the pinned manifest, or null when
 * the network has no public explorer / the manifest value fails trust checks.
 */
export function getTrustedExplorerBaseUrl(network: ExplorerNetwork): string | null {
  const manifest = TRUSTED_NETWORK_MANIFESTS[network];
  const expectedPath = EXPLORER_PATH_BY_NETWORK[network];
  if (expectedPath === null) return null;
  if (typeof manifest.explorerBaseUrl !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(manifest.explorerBaseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.hostname !== 'stellar.expert') return null;
  if (parsed.pathname.replace(/\/$/, '') !== expectedPath) return null;
  return `https://stellar.expert${expectedPath}`;
}

function isPendingIdentifier(id: unknown): boolean {
  if (id === null || id === undefined) return true;
  return typeof id === 'string' && (id.trim().length === 0 || id.trim().toLowerCase() === 'pending');
}

function invalidIdentifierMessage(target: ExplorerTarget): string {
  switch (target) {
    case 'tx':
      return 'Invalid transaction hash — no explorer link was generated.';
    case 'contract':
      return 'Invalid contract address — no explorer link was generated.';
    case 'account':
      return 'Invalid account address — no explorer link was generated.';
  }
}

function pendingMessage(target: ExplorerTarget): string {
  switch (target) {
    case 'tx':
      return 'Transaction pending — no explorer link yet.';
    case 'contract':
      return 'Contract pending — no explorer link yet.';
    case 'account':
      return 'Account pending — no explorer link yet.';
  }
}

export interface BuildExplorerLinkInput {
  network: string | null | undefined;
  target: ExplorerTarget;
  id: string | null | undefined;
}

/**
 * Builds an explorer link from a trusted network manifest and a validated id.
 * Fails closed to a `pending` or `unknown` state with no URL instead of
 * fabricating a link.
 */
export function buildExplorerLink({ network, target, id }: BuildExplorerLinkInput): ExplorerLinkResult {
  if (!isExplorerNetwork(network)) {
    return {
      state: 'unknown',
      reason: 'unknown-network',
      message: 'Unknown network — no explorer link was generated.',
    };
  }
  if (isPendingIdentifier(id)) {
    return { state: 'pending', message: pendingMessage(target) };
  }

  let normalizedId: string | null;
  switch (target) {
    case 'tx':
      normalizedId = validateTransactionHash(id);
      break;
    case 'contract':
      normalizedId = isValidContractAddress(id) ? id : null;
      break;
    case 'account':
      normalizedId = isValidAccountAddress(id) ? id : null;
      break;
  }
  if (!normalizedId) {
    return {
      state: 'unknown',
      reason: 'invalid-identifier',
      message: invalidIdentifierMessage(target),
    };
  }

  const baseUrl = getTrustedExplorerBaseUrl(network);
  if (!baseUrl) {
    return {
      state: 'unknown',
      reason: 'explorer-unavailable',
      message: `No trusted explorer is configured for ${explorerNetworkDisplayName(network)} — no explorer link was generated.`,
    };
  }

  return {
    state: 'ready',
    url: `${baseUrl}/${target}/${normalizedId}`,
    network,
    target,
    id: normalizedId,
  };
}
