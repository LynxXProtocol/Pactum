/**
 * Pure-TypeScript Stellar StrKey validation and signing-material guards.
 *
 * Implements SEP-23 version-byte and CRC16-XModem checksum verification so
 * contract addresses (`C...`), account addresses (`G...`), and secret seeds
 * (`S...`) are validated fail-closed without runtime SDK dependencies or
 * network calls.
 */
import { fail } from './errors.js';
import type { Network } from './types.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STRKEY_LENGTH = 56;
const VERSION_BYTE_CONTRACT = 2 << 3; // 16 -> 'C'
const VERSION_BYTE_ED25519_PUBLIC_KEY = 6 << 3; // 48 -> 'G'
const VERSION_BYTE_ED25519_SECRET_SEED = 18 << 3; // 144 -> 'S'

const SENSITIVE_KEY_NAMES = new Set([
  'secret',
  'secretkey',
  'privatekey',
  'signingkey',
  'seed',
  'mnemonic',
  'buyersecret',
  'issuersecret',
  'callersecret',
  'arbitratorsecret',
]);

export const STELLAR_NETWORK_PASSPHRASES: Readonly<Record<Exclude<Network, 'custom'>, string>> =
  Object.freeze({
    testnet: 'Test SDF Network ; September 2015',
    mainnet: 'Public Global Stellar Network ; September 2015',
    futurenet: 'Test SDF Future Network ; October 2022',
  });

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of bytes) {
    let code = (crc >>> 8) & 0xff;
    code ^= byte & 0xff;
    code ^= code >>> 4;
    crc = (crc << 8) & 0xffff;
    crc ^= code;
    code = (code << 5) & 0xffff;
    crc ^= code;
    code = (code << 7) & 0xffff;
    crc ^= code;
  }
  return crc;
}

function decodeStrKey(address: string, expectedVersionByte: number): Uint8Array | null {
  if (typeof address !== 'string' || address.length !== STRKEY_LENGTH) {
    return null;
  }

  const out = new Uint8Array(35);
  let value = 0;
  let bits = 0;
  let written = 0;

  for (const char of address) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) {
      return null;
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[written++] = (value >> bits) & 0xff;
    }
  }

  if (written !== 35 || out[0] !== expectedVersionByte) {
    return null;
  }

  const expected = crc16Xmodem(out.subarray(0, 33));
  if (out[33] !== (expected & 0xff) || out[34] !== ((expected >> 8) & 0xff)) {
    return null;
  }

  return out.slice(1, 33);
}

/** True when `value` is a checksum-valid Stellar account address (`G...`). */
export function isValidAccountAddress(value: unknown): value is string {
  return typeof value === 'string' && decodeStrKey(value, VERSION_BYTE_ED25519_PUBLIC_KEY) !== null;
}

/** True when `value` is a checksum-valid Soroban contract address (`C...`). */
export function isValidContractAddress(value: unknown): value is string {
  return typeof value === 'string' && decodeStrKey(value, VERSION_BYTE_CONTRACT) !== null;
}

/** True when `value` is a checksum-valid escrow address (`C...` contract or `G...` account). */
export function isValidEscrowAddress(value: unknown): value is string {
  return isValidContractAddress(value) || isValidAccountAddress(value);
}

/** True when `value` is a checksum-valid Stellar secret seed (`S...`). */
export function isValidSecretSeed(value: unknown): boolean {
  return (
    typeof value === 'string' && decodeStrKey(value, VERSION_BYTE_ED25519_SECRET_SEED) !== null
  );
}

/**
 * Rejects any payload containing Stellar secret seeds or sensitive signing-material keys.
 * Fails closed without echoing the rejected value in error messages or details.
 */
export function assertNoSecretMaterial(
  value: unknown,
  context: string,
  seen = new WeakSet<object>(),
): void {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (isValidSecretSeed(trimmed)) {
      fail('SECRET_MATERIAL_REJECTED', `Signing material is not permitted in ${context}.`, {
        context,
        reason: 'secret_seed_detected',
      });
    }
    const candidates = trimmed.match(/\bS[A-Z2-7]{55}\b/gu);
    if (candidates?.some((token) => isValidSecretSeed(token))) {
      fail('SECRET_MATERIAL_REJECTED', `Signing material is not permitted in ${context}.`, {
        context,
        reason: 'secret_seed_embedded',
      });
    }
    return;
  }

  if (value === null || typeof value !== 'object') {
    return;
  }
  if (value instanceof Uint8Array) {
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoSecretMaterial(item, context, seen);
    }
    return;
  }

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (
      SENSITIVE_KEY_NAMES.has(key.toLowerCase()) &&
      entry !== undefined &&
      entry !== null &&
      entry !== ''
    ) {
      fail(
        'SECRET_MATERIAL_REJECTED',
        `Sensitive signing field "${key}" is not permitted in ${context}.`,
        { context, reason: 'sensitive_field' },
      );
    }
    assertNoSecretMaterial(entry, context, seen);
  }
}

/** Resolves the expected Stellar network passphrase for a pact network. */
export function expectedNetworkPassphrase(
  network: Network,
  customNetworkPassphrase?: string,
): string {
  if (network === 'custom') {
    const custom = customNetworkPassphrase?.trim();
    if (!custom) {
      fail(
        'NETWORK_MISMATCH',
        'Custom network requires an explicit configured network passphrase.',
        { network },
      );
    }
    return custom;
  }
  return STELLAR_NETWORK_PASSPHRASES[network];
}
