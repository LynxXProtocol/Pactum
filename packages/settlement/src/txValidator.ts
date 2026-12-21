/**
 * Strict unsigned provider transaction validator (PACT-030).
 *
 * Prevents a compromised RPC/escrow provider response from altering payment
 * intent before signing or submission. Decodes real Stellar/Soroban
 * `TransactionEnvelope` XDR in pure TypeScript (zero runtime SDK dependency,
 * zero network calls), verifies the exact canonical transaction hash, and
 * enforces fail-closed invariants on:
 *
 * - Envelope type (`ENVELOPE_TYPE_TX` v1 only; rejects v0 & fee-bump wrapping)
 * - Network identity (passphrase hashed into canonical transaction hash)
 * - Source account & exact sequence / replay guard
 * - Bounded, non-expired timebounds (and optional ledger bounds)
 * - Operation count & type (rejects extra or unexpected operations)
 * - Contract address, method name, decoded args, recipient, asset/issuer, amount
 * - Total fee cap and Soroban resource fee cap
 * - Signatures (unsigned by default; rejects pre-signed provider envelopes)
 * - PreconditionsV2 `extraSigners` (rejected unless explicitly allowed)
 * - Every `SorobanAuthorizationEntry` credential and recursive
 *   `SorobanAuthorizedInvocation` sub-invocation tree
 *
 * Never echoes secret seeds, raw XDR bytes, or signing material in errors.
 */
import { createHash } from 'node:crypto';
import { fail } from './errors.js';
import type { SettlementEnvelopeVerifier } from './execution.js';
import type { ReleaseEnvelopeVerifier } from './release.js';
import {
  assertNoSecretMaterial,
  expectedNetworkPassphrase,
  isValidAccountAddress,
  isValidContractAddress,
} from './strkey.js';
import { assetKey, type AssetRef, type Network } from './types.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const MAX_XDR_BYTES = 128 * 1024;
const MAX_SCVAL_DEPTH = 16;
const MAX_AUTH_DEPTH = 8;
const MAX_DECODED_ITEMS = 1_024;
const DEFAULT_MAX_TIMEOUT_SECONDS = 300;

const ENVELOPE_TYPE_TX_V0 = 0;
const ENVELOPE_TYPE_TX = 2;
const ENVELOPE_TYPE_TX_FEE_BUMP = 5;

const OP_TYPE_PAYMENT = 1;
const OP_TYPE_INVOKE_HOST_FUNCTION = 24;
const OP_TYPE_EXTEND_FOOTPRINT_TTL = 25;
const OP_TYPE_RESTORE_FOOTPRINT = 26;

const HOST_FN_INVOKE_CONTRACT = 0;
const HOST_FN_CREATE_CONTRACT = 1;
const HOST_FN_UPLOAD_CONTRACT_WASM = 2;
const HOST_FN_CREATE_CONTRACT_V2 = 3;

const CRED_SOURCE_ACCOUNT = 0;
const CRED_ADDRESS = 1;
const CRED_ADDRESS_V2 = 2;
const CRED_ADDRESS_WITH_DELEGATES = 3;

const AUTH_FN_CONTRACT = 0;
const AUTH_FN_CREATE_CONTRACT = 1;
const AUTH_FN_CREATE_CONTRACT_V2 = 2;

const VERSION_BYTE_ED25519_PUBLIC_KEY = 6 << 3;
const VERSION_BYTE_CONTRACT = 2 << 3;

// ─── StrKey encoding (for decoded XDR raw 32-byte keys/hashes) ───────────────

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

function encodeStrKey(versionByte: number, payload32: Uint8Array): string {
  const buf = new Uint8Array(35);
  buf[0] = versionByte;
  buf.set(payload32, 1);
  const checksum = crc16Xmodem(buf.subarray(0, 33));
  buf[33] = checksum & 0xff;
  buf[34] = (checksum >>> 8) & 0xff;

  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

function sha256(data: Uint8Array): Uint8Array {
  return createHash('sha256').update(data).digest();
}

// ─── Minimal RFC 4506 XDR binary reader ─────────────────────────────────────

class XdrReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  public offset = 0;
  private itemCount = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  sliceFrom(start: number, end = this.offset): Uint8Array {
    return this.bytes.subarray(start, end);
  }

  private ensure(n: number): void {
    if (n < 0 || this.offset + n > this.bytes.length) {
      throw new Error('Unexpected end of XDR payload');
    }
  }

  countItem(): void {
    this.itemCount += 1;
    if (this.itemCount > MAX_DECODED_ITEMS) {
      throw new Error('XDR payload exceeds maximum decoded item limit');
    }
  }

  readInt32(): number {
    this.ensure(4);
    const val = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return val;
  }

  readUint32(): number {
    this.ensure(4);
    const val = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return val;
  }

  readInt64(): bigint {
    this.ensure(8);
    const val = this.view.getBigInt64(this.offset, false);
    this.offset += 8;
    return val;
  }

  readUint64(): bigint {
    this.ensure(8);
    const val = this.view.getBigUint64(this.offset, false);
    this.offset += 8;
    return val;
  }

  readBool(): boolean {
    const v = this.readUint32();
    if (v === 0) return false;
    if (v === 1) return true;
    throw new Error('Invalid XDR bool discriminant');
  }

  readFixedOpaque(length: number): Uint8Array {
    this.ensure(length);
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    const pad = (4 - (length % 4)) % 4;
    this.ensure(length + pad);
    for (let i = 0; i < pad; i += 1) {
      if (this.bytes[this.offset + length + i] !== 0) {
        throw new Error('Non-zero XDR opaque padding');
      }
    }
    this.offset += length + pad;
    return slice;
  }

  readVarOpaque(maxLength = MAX_XDR_BYTES): Uint8Array {
    const len = this.readUint32();
    if (len > maxLength) {
      throw new Error('XDR opaque length exceeds limit');
    }
    return this.readFixedOpaque(len);
  }

  readString(maxLength = 4096): string {
    const bytes = this.readVarOpaque(maxLength);
    return Buffer.from(bytes).toString('utf8');
  }

  readArrayLen(maxCount = MAX_DECODED_ITEMS): number {
    const len = this.readUint32();
    if (len > maxCount) {
      throw new Error('XDR array length exceeds limit');
    }
    return len;
  }

  readOption<T>(fn: () => T): T | null {
    const present = this.readBool();
    return present ? fn() : null;
  }
}

// ─── Decoded types ──────────────────────────────────────────────────────────

export interface DecodedMuxedAccount {
  readonly accountId: string;
  readonly muxedId: bigint | null;
}

export type DecodedScVal =
  | { readonly type: 'bool'; readonly value: boolean }
  | { readonly type: 'void' }
  | { readonly type: 'error'; readonly errorType: number; readonly code: number }
  | { readonly type: 'u32'; readonly value: number }
  | { readonly type: 'i32'; readonly value: number }
  | { readonly type: 'u64'; readonly value: bigint }
  | { readonly type: 'i64'; readonly value: bigint }
  | { readonly type: 'timepoint'; readonly value: bigint }
  | { readonly type: 'duration'; readonly value: bigint }
  | { readonly type: 'u128'; readonly value: bigint }
  | { readonly type: 'i128'; readonly value: bigint }
  | { readonly type: 'u256'; readonly hex: string }
  | { readonly type: 'i256'; readonly hex: string }
  | { readonly type: 'bytes'; readonly hex: string }
  | { readonly type: 'string'; readonly value: string }
  | { readonly type: 'symbol'; readonly value: string }
  | { readonly type: 'vec'; readonly values: readonly DecodedScVal[] | null }
  | {
      readonly type: 'map';
      readonly entries: readonly { readonly key: DecodedScVal; readonly val: DecodedScVal }[] | null;
    }
  | { readonly type: 'address'; readonly value: string }
  | { readonly type: 'contract_instance' }
  | { readonly type: 'ledger_key_contract_instance' }
  | { readonly type: 'ledger_key_nonce'; readonly nonce: bigint }
  | { readonly type: 'executable_tag' };

export interface DecodedAuthorizedContractFn {
  readonly kind: 'contract_fn';
  readonly contractAddress: string;
  readonly functionName: string;
  readonly args: readonly DecodedScVal[];
}

export interface DecodedAuthorizedOtherFn {
  readonly kind: 'create_contract' | 'create_contract_v2';
}

export interface DecodedAuthorizedInvocation {
  readonly fn: DecodedAuthorizedContractFn | DecodedAuthorizedOtherFn;
  readonly subInvocations: readonly DecodedAuthorizedInvocation[];
}

export interface DecodedAuthEntry {
  readonly credentialType:
    | 'source_account'
    | 'address'
    | 'address_v2'
    | 'address_with_delegates';
  readonly address: string | null;
  readonly nonce: bigint | null;
  readonly signatureExpirationLedger: number | null;
  readonly hasSignature: boolean;
  readonly hasDelegates: boolean;
  readonly rootInvocation: DecodedAuthorizedInvocation;
}

export type DecodedOperationBody =
  | {
      readonly kind: 'payment';
      readonly destination: DecodedMuxedAccount;
      readonly asset: AssetRef;
      readonly amount: bigint;
    }
  | {
      readonly kind: 'invoke_contract';
      readonly contractAddress: string;
      readonly functionName: string;
      readonly args: readonly DecodedScVal[];
      readonly auth: readonly DecodedAuthEntry[];
    }
  | {
      readonly kind: 'other_host_function';
      readonly hostFnType: number;
      readonly auth: readonly DecodedAuthEntry[];
    }
  | {
      readonly kind: 'restore_footprint';
    }
  | {
      readonly kind: 'unsupported';
      readonly opType: number;
    };

export interface DecodedOperation {
  readonly sourceAccount: DecodedMuxedAccount | null;
  readonly body: DecodedOperationBody;
}

export interface DecodedTransactionEnvelope {
  readonly envelopeType: number;
  readonly sourceAccount: DecodedMuxedAccount;
  readonly feeStroops: bigint;
  readonly sequence: bigint;
  readonly minTime: number | null;
  readonly maxTime: number | null;
  readonly minLedger: number | null;
  readonly maxLedger: number | null;
  readonly extraSignerCount: number;
  readonly operations: readonly DecodedOperation[];
  readonly resourceFeeStroops: bigint | null;
  readonly signatureCount: number;
  readonly rawTxBytes: Uint8Array;
}

// ─── XDR decoders ───────────────────────────────────────────────────────────

function readPublicKey(reader: XdrReader): string {
  const keyType = reader.readInt32();
  if (keyType !== 0) {
    throw new Error('Unsupported public key type');
  }
  const keyBytes = reader.readFixedOpaque(32);
  return encodeStrKey(VERSION_BYTE_ED25519_PUBLIC_KEY, keyBytes);
}

function readMuxedAccount(reader: XdrReader): DecodedMuxedAccount {
  const cryptoType = reader.readInt32();
  if (cryptoType === 0) {
    const keyBytes = reader.readFixedOpaque(32);
    return {
      accountId: encodeStrKey(VERSION_BYTE_ED25519_PUBLIC_KEY, keyBytes),
      muxedId: null,
    };
  }
  if (cryptoType === 256) {
    const muxedId = reader.readUint64();
    const keyBytes = reader.readFixedOpaque(32);
    return {
      accountId: encodeStrKey(VERSION_BYTE_ED25519_PUBLIC_KEY, keyBytes),
      muxedId,
    };
  }
  throw new Error('Unsupported MuxedAccount discriminant');
}

function readAsset(reader: XdrReader): AssetRef {
  const assetType = reader.readInt32();
  if (assetType === 0) {
    return { code: 'XLM', issuer: null };
  }
  if (assetType === 1) {
    const codeBytes = reader.readFixedOpaque(4);
    const code = Buffer.from(codeBytes).toString('ascii').replace(/\0+$/u, '');
    const issuer = readPublicKey(reader);
    return { code, issuer };
  }
  if (assetType === 2) {
    const codeBytes = reader.readFixedOpaque(12);
    const code = Buffer.from(codeBytes).toString('ascii').replace(/\0+$/u, '');
    const issuer = readPublicKey(reader);
    return { code, issuer };
  }
  throw new Error('Unsupported AssetType discriminant');
}

function readTrustLineAsset(reader: XdrReader): void {
  const assetType = reader.readInt32();
  if (assetType === 0) return;
  if (assetType === 1) {
    reader.readFixedOpaque(4);
    readPublicKey(reader);
    return;
  }
  if (assetType === 2) {
    reader.readFixedOpaque(12);
    readPublicKey(reader);
    return;
  }
  if (assetType === 3) {
    reader.readFixedOpaque(32);
    return;
  }
  throw new Error('Unsupported TrustLineAsset discriminant');
}

function skipSignerKey(reader: XdrReader): void {
  const keyType = reader.readInt32();
  switch (keyType) {
    case 0: // ed25519
    case 1: // preAuthTx
    case 2: // hashX
      reader.readFixedOpaque(32);
      return;
    case 3: {
      // ed25519SignedPayload
      reader.readFixedOpaque(32);
      reader.readVarOpaque(64);
      return;
    }
    default:
      throw new Error('Unsupported SignerKey discriminant');
  }
}

function readScAddress(reader: XdrReader): string {
  const addrType = reader.readInt32();
  if (addrType === 0) {
    return readPublicKey(reader);
  }
  if (addrType === 1) {
    return encodeStrKey(VERSION_BYTE_CONTRACT, reader.readFixedOpaque(32));
  }
  if (addrType === 2) {
    // MuxedAccount (id + ed25519) -> return underlying G-address for identity comparison
    reader.readUint64();
    return encodeStrKey(VERSION_BYTE_ED25519_PUBLIC_KEY, reader.readFixedOpaque(32));
  }
  if (addrType === 3) {
    const cbType = reader.readInt32();
    if (cbType !== 0) throw new Error('Unsupported ClaimableBalanceId type');
    return `claimable:${bytesToHex(reader.readFixedOpaque(32))}`;
  }
  if (addrType === 4) {
    return `pool:${bytesToHex(reader.readFixedOpaque(32))}`;
  }
  if (addrType === 5) {
    // MuxedContract (id + contractId)
    reader.readUint64();
    return encodeStrKey(VERSION_BYTE_CONTRACT, reader.readFixedOpaque(32));
  }
  throw new Error('Unsupported ScAddressType discriminant');
}

function skipContractExecutable(reader: XdrReader): void {
  const execType = reader.readInt32();
  if (execType === 0) {
    reader.readFixedOpaque(32); // wasm hash
    return;
  }
  if (execType === 1) {
    return; // StellarAsset
  }
  if (execType === 2) {
    // ExternalRef (opaque bytes / hash) — read uint32 tag/hash defensively
    throw new Error('Unsupported ContractExecutableType discriminant');
  }
  throw new Error('Unsupported ContractExecutableType discriminant');
}

function readScVal(reader: XdrReader, depth = 0): DecodedScVal {
  if (depth > MAX_SCVAL_DEPTH) {
    throw new Error('ScVal nesting exceeds maximum depth');
  }
  reader.countItem();
  const scvType = reader.readInt32();
  switch (scvType) {
    case 0: // scvBool
      return { type: 'bool', value: reader.readBool() };
    case 1: // scvVoid
      return { type: 'void' };
    case 2: {
      // scvError
      const errorType = reader.readInt32();
      const code = reader.readUint32();
      return { type: 'error', errorType, code };
    }
    case 3: // scvU32
      return { type: 'u32', value: reader.readUint32() };
    case 4: // scvI32
      return { type: 'i32', value: reader.readInt32() };
    case 5: // scvU64
      return { type: 'u64', value: reader.readUint64() };
    case 6: // scvI64
      return { type: 'i64', value: reader.readInt64() };
    case 7: // scvTimepoint
      return { type: 'timepoint', value: reader.readUint64() };
    case 8: // scvDuration
      return { type: 'duration', value: reader.readUint64() };
    case 9: {
      // scvU128
      const hi = reader.readUint64();
      const lo = reader.readUint64();
      return { type: 'u128', value: (hi << 64n) | lo };
    }
    case 10: {
      // scvI128
      const hi = reader.readInt64();
      const lo = reader.readUint64();
      return { type: 'i128', value: (hi << 64n) | lo };
    }
    case 11: {
      // scvU256
      return { type: 'u256', hex: bytesToHex(reader.readFixedOpaque(32)) };
    }
    case 12: {
      // scvI256
      return { type: 'i256', hex: bytesToHex(reader.readFixedOpaque(32)) };
    }
    case 13: // scvBytes
      return { type: 'bytes', hex: bytesToHex(reader.readVarOpaque()) };
    case 14: // scvString
      return { type: 'string', value: reader.readString() };
    case 15: // scvSymbol
      return { type: 'symbol', value: reader.readString(256) };
    case 16: {
      // scvVec (Option<Vec<ScVal>>)
      const values = reader.readOption(() => {
        const len = reader.readArrayLen();
        const items: DecodedScVal[] = [];
        for (let i = 0; i < len; i += 1) {
          items.push(readScVal(reader, depth + 1));
        }
        return items;
      });
      return { type: 'vec', values };
    }
    case 17: {
      // scvMap (Option<Vec<ScMapEntry>>)
      const entries = reader.readOption(() => {
        const len = reader.readArrayLen();
        const items: { key: DecodedScVal; val: DecodedScVal }[] = [];
        for (let i = 0; i < len; i += 1) {
          const key = readScVal(reader, depth + 1);
          const val = readScVal(reader, depth + 1);
          items.push({ key, val });
        }
        return items;
      });
      return { type: 'map', entries };
    }
    case 18: // scvAddress
      return { type: 'address', value: readScAddress(reader) };
    case 19: {
      // scvContractInstance
      skipContractExecutable(reader);
      reader.readOption(() => {
        const len = reader.readArrayLen();
        for (let i = 0; i < len; i += 1) {
          readScVal(reader, depth + 1);
          readScVal(reader, depth + 1);
        }
      });
      return { type: 'contract_instance' };
    }
    case 20: // scvLedgerKeyContractInstance
      return { type: 'ledger_key_contract_instance' };
    case 21: // scvLedgerKeyNonce
      return { type: 'ledger_key_nonce', nonce: reader.readInt64() };
    case 22: {
      // scvExecutableTag
      skipContractExecutable(reader);
      return { type: 'executable_tag' };
    }
    default:
      throw new Error(`Unsupported ScValType discriminant: ${scvType}`);
  }
}

function skipContractIdPreimage(reader: XdrReader): void {
  const preimageType = reader.readInt32();
  if (preimageType === 0) {
    readScAddress(reader);
    reader.readFixedOpaque(32);
    return;
  }
  if (preimageType === 1) {
    readAsset(reader);
    return;
  }
  throw new Error('Unsupported ContractIdPreimage discriminant');
}

function readAuthorizedInvocation(reader: XdrReader, depth = 0): DecodedAuthorizedInvocation {
  if (depth > MAX_AUTH_DEPTH) {
    throw new Error('Authorized invocation nesting exceeds maximum depth');
  }
  reader.countItem();
  const fnType = reader.readInt32();
  let fn: DecodedAuthorizedContractFn | DecodedAuthorizedOtherFn;
  if (fnType === AUTH_FN_CONTRACT) {
    const contractAddress = readScAddress(reader);
    const functionName = reader.readString(256);
    const argLen = reader.readArrayLen();
    const args: DecodedScVal[] = [];
    for (let i = 0; i < argLen; i += 1) {
      args.push(readScVal(reader, 1));
    }
    fn = { kind: 'contract_fn', contractAddress, functionName, args };
  } else if (fnType === AUTH_FN_CREATE_CONTRACT) {
    skipContractIdPreimage(reader);
    skipContractExecutable(reader);
    fn = { kind: 'create_contract' };
  } else if (fnType === AUTH_FN_CREATE_CONTRACT_V2) {
    skipContractIdPreimage(reader);
    skipContractExecutable(reader);
    const argLen = reader.readArrayLen();
    for (let i = 0; i < argLen; i += 1) {
      readScVal(reader, 1);
    }
    fn = { kind: 'create_contract_v2' };
  } else {
    throw new Error('Unsupported SorobanAuthorizedFunctionType discriminant');
  }

  const subLen = reader.readArrayLen();
  const subInvocations: DecodedAuthorizedInvocation[] = [];
  for (let i = 0; i < subLen; i += 1) {
    subInvocations.push(readAuthorizedInvocation(reader, depth + 1));
  }
  return { fn, subInvocations };
}

function skipDelegateSignature(reader: XdrReader, depth = 0): void {
  if (depth > MAX_AUTH_DEPTH) {
    throw new Error('Delegate signature nesting exceeds maximum depth');
  }
  readScAddress(reader);
  readScVal(reader, 1);
  const nestedLen = reader.readArrayLen();
  for (let i = 0; i < nestedLen; i += 1) {
    skipDelegateSignature(reader, depth + 1);
  }
}

function readAuthEntries(reader: XdrReader): DecodedAuthEntry[] {
  const len = reader.readArrayLen();
  const entries: DecodedAuthEntry[] = [];
  for (let i = 0; i < len; i += 1) {
    reader.countItem();
    const credType = reader.readInt32();
    let credentialType: DecodedAuthEntry['credentialType'];
    let address: string | null = null;
    let nonce: bigint | null = null;
    let signatureExpirationLedger: number | null = null;
    let hasSignature = false;
    let hasDelegates = false;

    if (credType === CRED_SOURCE_ACCOUNT) {
      credentialType = 'source_account';
    } else if (credType === CRED_ADDRESS || credType === CRED_ADDRESS_V2) {
      credentialType = credType === CRED_ADDRESS ? 'address' : 'address_v2';
      address = readScAddress(reader);
      nonce = reader.readInt64();
      signatureExpirationLedger = reader.readUint32();
      const sig = readScVal(reader, 1);
      hasSignature = sig.type !== 'void';
    } else if (credType === CRED_ADDRESS_WITH_DELEGATES) {
      credentialType = 'address_with_delegates';
      address = readScAddress(reader);
      nonce = reader.readInt64();
      signatureExpirationLedger = reader.readUint32();
      const sig = readScVal(reader, 1);
      hasSignature = sig.type !== 'void';
      const delegateCount = reader.readArrayLen();
      hasDelegates = delegateCount > 0;
      for (let d = 0; d < delegateCount; d += 1) {
        skipDelegateSignature(reader, 1);
      }
    } else {
      throw new Error('Unsupported SorobanCredentialsType discriminant');
    }

    const rootInvocation = readAuthorizedInvocation(reader, 0);
    entries.push({
      credentialType,
      address,
      nonce,
      signatureExpirationLedger,
      hasSignature,
      hasDelegates,
      rootInvocation,
    });
  }
  return entries;
}

function skipLedgerKey(reader: XdrReader): void {
  const entryType = reader.readInt32();
  switch (entryType) {
    case 0: // account
      readPublicKey(reader);
      return;
    case 1: // trustline
      readPublicKey(reader);
      readTrustLineAsset(reader);
      return;
    case 2: // offer
      readPublicKey(reader);
      reader.readInt64();
      return;
    case 3: // data
      readPublicKey(reader);
      reader.readString(64);
      return;
    case 4: {
      // claimableBalance
      const cbType = reader.readInt32();
      if (cbType !== 0) throw new Error('Unsupported ClaimableBalanceId type');
      reader.readFixedOpaque(32);
      return;
    }
    case 5: // liquidityPool
      reader.readFixedOpaque(32);
      return;
    case 6: // contractData
      readScAddress(reader);
      readScVal(reader, 0);
      reader.readInt32(); // durability
      return;
    case 7: // contractCode
      reader.readFixedOpaque(32);
      return;
    case 8: // configSetting
      reader.readInt32();
      return;
    case 9: // ttl
      reader.readFixedOpaque(32);
      return;
    default:
      throw new Error('Unsupported LedgerEntryType discriminant');
  }
}

function readSorobanTransactionData(reader: XdrReader): bigint {
  const extV = reader.readInt32();
  if (extV === 1) {
    const archivedLen = reader.readArrayLen();
    for (let i = 0; i < archivedLen; i += 1) {
      reader.readUint32();
    }
  } else if (extV !== 0) {
    throw new Error('Unsupported SorobanTransactionDataExt discriminant');
  }

  // SorobanResources.footprint
  const readOnlyLen = reader.readArrayLen();
  for (let i = 0; i < readOnlyLen; i += 1) {
    skipLedgerKey(reader);
  }
  const readWriteLen = reader.readArrayLen();
  for (let i = 0; i < readWriteLen; i += 1) {
    skipLedgerKey(reader);
  }
  // instructions, diskReadBytes, writeBytes
  reader.readUint32();
  reader.readUint32();
  reader.readUint32();

  return reader.readInt64(); // resourceFee
}

function readMemo(reader: XdrReader): void {
  const memoType = reader.readInt32();
  switch (memoType) {
    case 0: // MEMO_NONE
      return;
    case 1: // MEMO_TEXT
      reader.readString(28);
      return;
    case 2: // MEMO_ID
      reader.readUint64();
      return;
    case 3: // MEMO_HASH
    case 4: // MEMO_RETURN
      reader.readFixedOpaque(32);
      return;
    default:
      throw new Error('Unsupported MemoType discriminant');
  }
}

function readPreconditions(reader: XdrReader): {
  minTime: number | null;
  maxTime: number | null;
  minLedger: number | null;
  maxLedger: number | null;
  extraSignerCount: number;
} {
  const condType = reader.readInt32();
  if (condType === 0) {
    return {
      minTime: null,
      maxTime: null,
      minLedger: null,
      maxLedger: null,
      extraSignerCount: 0,
    };
  }
  if (condType === 1) {
    const minTime = Number(reader.readUint64());
    const maxTime = Number(reader.readUint64());
    return { minTime, maxTime, minLedger: null, maxLedger: null, extraSignerCount: 0 };
  }
  if (condType === 2) {
    const timeBounds = reader.readOption(() => ({
      minTime: Number(reader.readUint64()),
      maxTime: Number(reader.readUint64()),
    }));
    const ledgerBounds = reader.readOption(() => ({
      minLedger: reader.readUint32(),
      maxLedger: reader.readUint32(),
    }));
    reader.readOption(() => reader.readInt64()); // minSeqNum
    reader.readUint64(); // minSeqAge
    reader.readUint32(); // minSeqLedgerGap
    const extraSignerCount = reader.readArrayLen(16);
    for (let i = 0; i < extraSignerCount; i += 1) {
      skipSignerKey(reader);
    }
    return {
      minTime: timeBounds ? timeBounds.minTime : null,
      maxTime: timeBounds ? timeBounds.maxTime : null,
      minLedger: ledgerBounds ? ledgerBounds.minLedger : null,
      maxLedger: ledgerBounds ? ledgerBounds.maxLedger : null,
      extraSignerCount,
    };
  }
  throw new Error('Unsupported PreconditionType discriminant');
}

function readOperation(reader: XdrReader): DecodedOperation {
  reader.countItem();
  const sourceAccount = reader.readOption(() => readMuxedAccount(reader));
  const opType = reader.readInt32();

  if (opType === OP_TYPE_PAYMENT) {
    const destination = readMuxedAccount(reader);
    const asset = readAsset(reader);
    const amount = reader.readInt64();
    return {
      sourceAccount,
      body: { kind: 'payment', destination, asset, amount },
    };
  }

  if (opType === OP_TYPE_INVOKE_HOST_FUNCTION) {
    const hostFnType = reader.readInt32();
    if (hostFnType === HOST_FN_INVOKE_CONTRACT) {
      const contractAddress = readScAddress(reader);
      const functionName = reader.readString(256);
      const argLen = reader.readArrayLen();
      const args: DecodedScVal[] = [];
      for (let i = 0; i < argLen; i += 1) {
        args.push(readScVal(reader, 0));
      }
      const auth = readAuthEntries(reader);
      return {
        sourceAccount,
        body: { kind: 'invoke_contract', contractAddress, functionName, args, auth },
      };
    }

    if (hostFnType === HOST_FN_CREATE_CONTRACT) {
      skipContractIdPreimage(reader);
      skipContractExecutable(reader);
      const auth = readAuthEntries(reader);
      return { sourceAccount, body: { kind: 'other_host_function', hostFnType, auth } };
    }
    if (hostFnType === HOST_FN_UPLOAD_CONTRACT_WASM) {
      reader.readVarOpaque();
      const auth = readAuthEntries(reader);
      return { sourceAccount, body: { kind: 'other_host_function', hostFnType, auth } };
    }
    if (hostFnType === HOST_FN_CREATE_CONTRACT_V2) {
      skipContractIdPreimage(reader);
      skipContractExecutable(reader);
      const argLen = reader.readArrayLen();
      for (let i = 0; i < argLen; i += 1) {
        readScVal(reader, 0);
      }
      const auth = readAuthEntries(reader);
      return { sourceAccount, body: { kind: 'other_host_function', hostFnType, auth } };
    }
    throw new Error('Unsupported HostFunctionType discriminant');
  }

  if (opType === OP_TYPE_RESTORE_FOOTPRINT) {
    const extV = reader.readInt32();
    if (extV !== 0) throw new Error('Unsupported RestoreFootprintOp ext discriminant');
    return { sourceAccount, body: { kind: 'restore_footprint' } };
  }

  if (opType === OP_TYPE_EXTEND_FOOTPRINT_TTL) {
    const extV = reader.readInt32();
    if (extV !== 0) throw new Error('Unsupported ExtendFootprintTTLOp ext discriminant');
    reader.readUint32();
    return { sourceAccount, body: { kind: 'unsupported', opType } };
  }

  // Record exact unsupported opType and stop without failing as generic parse error.
  return { sourceAccount, body: { kind: 'unsupported', opType } };
}

/**
 * Decodes a base64 Stellar `TransactionEnvelope` XDR string.
 * Rejects non-V1 envelopes (including FeeBump wrapping) and trailing bytes.
 */
export function decodeUnsignedTransactionEnvelope(envelopeXdr: string): DecodedTransactionEnvelope {
  if (
    typeof envelopeXdr !== 'string' ||
    envelopeXdr.length < 8 ||
    envelopeXdr.length % 4 !== 0 ||
    !BASE64_PATTERN.test(envelopeXdr)
  ) {
    fail('MALFORMED_TRANSACTION', 'Provider transaction envelope is not valid base64 XDR.');
  }

  const rawBuffer = Buffer.from(envelopeXdr, 'base64');
  if (rawBuffer.length > MAX_XDR_BYTES) {
    fail('MALFORMED_TRANSACTION', 'Provider transaction envelope exceeds maximum allowed size.');
  }
  const bytes = new Uint8Array(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength);
  const reader = new XdrReader(bytes);

  let envelopeType: number;
  try {
    envelopeType = reader.readInt32();
  } catch {
    fail('MALFORMED_TRANSACTION', 'Provider transaction envelope could not be decoded.');
  }

  if (envelopeType === ENVELOPE_TYPE_TX_FEE_BUMP) {
    fail(
      'EXTRA_OPERATIONS',
      'Fee-bump wrapped provider transactions are rejected; expected a plain TransactionV1Envelope.',
    );
  }
  if (envelopeType === ENVELOPE_TYPE_TX_V0) {
    fail(
      'MALFORMED_TRANSACTION',
      'Legacy TransactionV0Envelope is not supported; expected TransactionV1Envelope.',
    );
  }
  if (envelopeType !== ENVELOPE_TYPE_TX) {
    fail('MALFORMED_TRANSACTION', 'Unsupported TransactionEnvelope type.', { envelopeType });
  }

  try {
    const txStart = reader.offset;
    const sourceAccount = readMuxedAccount(reader);
    const feeStroops = BigInt(reader.readUint32());
    const sequence = reader.readInt64();
    const cond = readPreconditions(reader);
    readMemo(reader);

    const opCount = reader.readArrayLen(100);
    const operations: DecodedOperation[] = [];
    let stoppedEarlyOnUnsupported = false;
    for (let i = 0; i < opCount; i += 1) {
      const op = readOperation(reader);
      operations.push(op);
      if (op.body.kind === 'unsupported') {
        stoppedEarlyOnUnsupported = true;
        break;
      }
    }

    if (stoppedEarlyOnUnsupported) {
      return {
        envelopeType,
        sourceAccount,
        feeStroops,
        sequence,
        minTime: cond.minTime,
        maxTime: cond.maxTime,
        minLedger: cond.minLedger,
        maxLedger: cond.maxLedger,
        extraSignerCount: cond.extraSignerCount,
        operations,
        resourceFeeStroops: null,
        signatureCount: 0,
        rawTxBytes: new Uint8Array(),
      };
    }

    const extV = reader.readInt32();
    let resourceFeeStroops: bigint | null = null;
    if (extV === 1) {
      resourceFeeStroops = readSorobanTransactionData(reader);
    } else if (extV !== 0) {
      throw new Error('Unsupported TransactionExt discriminant');
    }
    const txEnd = reader.offset;

    const signatureCount = reader.readArrayLen(20);
    for (let i = 0; i < signatureCount; i += 1) {
      reader.readFixedOpaque(4); // hint
      reader.readVarOpaque(64); // signature bytes
    }

    if (reader.remaining !== 0) {
      fail('MALFORMED_TRANSACTION', 'Provider transaction envelope contains trailing bytes.');
    }

    return {
      envelopeType,
      sourceAccount,
      feeStroops,
      sequence,
      minTime: cond.minTime,
      maxTime: cond.maxTime,
      minLedger: cond.minLedger,
      maxLedger: cond.maxLedger,
      extraSignerCount: cond.extraSignerCount,
      operations,
      resourceFeeStroops,
      signatureCount,
      rawTxBytes: reader.sliceFrom(txStart, txEnd),
    };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.name === 'SettlementError') {
      throw error;
    }
    fail('MALFORMED_TRANSACTION', 'Provider transaction envelope could not be decoded.');
  }
}

/**
 * Computes the canonical Stellar transaction hash for a decoded V1 transaction
 * on the given network passphrase:
 * `SHA-256(SHA-256(networkPassphrase) || uint32(ENVELOPE_TYPE_TX) || rawTxBytes)`.
 */
export function computeTransactionHash(
  rawTxBytes: Uint8Array,
  networkPassphrase: string,
): string {
  const networkId = sha256(Buffer.from(networkPassphrase, 'utf8'));
  const typeTag = Buffer.alloc(4);
  typeTag.writeInt32BE(ENVELOPE_TYPE_TX, 0);
  const preimage = new Uint8Array(networkId.length + typeTag.length + rawTxBytes.length);
  preimage.set(networkId, 0);
  preimage.set(typeTag, networkId.length);
  preimage.set(rawTxBytes, networkId.length + typeTag.length);
  return bytesToHex(sha256(preimage));
}

// ─── Semantic payment-intent validation ─────────────────────────────────────

export interface AllowedAuthInvocationTarget {
  readonly contractAddress: string;
  readonly functionName: string;
}

export interface ExpectedPaymentOperation {
  readonly kind: 'payment';
  readonly destination: string;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly sourceAccount?: string;
}

export interface ExpectedInvokeContractOperation {
  readonly kind: 'invoke_contract';
  readonly contractAddress: string;
  readonly functionName: string;
  /** Optional exact decoded argument count or matchers. */
  readonly expectedArgs?: readonly DecodedScVal[];
  /** Optional semantic bindings checked against decoded contract args. */
  readonly recipient?: string;
  readonly recipientArgIndex?: number;
  readonly assetContractAddress?: string;
  readonly assetArgIndex?: number;
  readonly amount?: bigint;
  readonly amountArgIndex?: number;
  readonly sourceAccount?: string;
}

export interface ExpectedRestoreFootprintOperation {
  readonly kind: 'restore_footprint';
  readonly sourceAccount?: string;
}

export type ExpectedTransactionOperation =
  | ExpectedPaymentOperation
  | ExpectedInvokeContractOperation
  | ExpectedRestoreFootprintOperation;

export interface ExpectedTransactionIntent {
  readonly pactId?: string;
  readonly network: Network;
  readonly networkPassphrase?: string;
  readonly sourceAccount: string;
  readonly expectedSequence?: bigint;
  readonly isSequenceConsumed?: (sourceAccount: string, sequence: bigint) => boolean;
  readonly nowSeconds: number;
  readonly maxTimeoutSeconds?: number;
  readonly currentLedger?: number;
  readonly maxFeeStroops: bigint;
  readonly maxResourceFeeStroops?: bigint;
  readonly expectedOperation: ExpectedTransactionOperation;
  /** Allowed Soroban auth credential signers. Defaults to `[sourceAccount]`. */
  readonly allowedAuthSigners?: readonly string[];
  /**
   * Allowed `(contractAddress, functionName)` targets across the root auth
   * invocation and ALL recursive `subInvocations`. Defaults to the expected
   * contract invocation target itself (and empty for non-contract ops).
   */
  readonly allowedAuthTargets?: readonly AllowedAuthInvocationTarget[];
  /** Reject any pre-existing signatures on the envelope (defaults to true). */
  readonly requireUnsigned?: boolean;
  /** Reject PreconditionsV2.extraSigners (defaults to true). */
  readonly forbidExtraSigners?: boolean;
  /** Reject muxed source/destination accounts (defaults to true). */
  readonly forbidMuxedAccounts?: boolean;
  /** Optional expected canonical transaction hash (e.g. from displayed user intent). */
  readonly expectedTransactionHash?: string;
}

export interface ValidatedUnsignedTransaction {
  readonly transactionHash: string;
  readonly network: Network;
  readonly sourceAccount: string;
  readonly sequence: bigint;
  readonly feeStroops: bigint;
  readonly resourceFeeStroops: bigint | null;
  readonly minTime: number;
  readonly maxTime: number;
  readonly operationCount: number;
  readonly operationKind: 'payment' | 'invoke_contract' | 'restore_footprint';
  readonly contractAddress: string | null;
  readonly functionName: string | null;
  readonly recipient: string | null;
  readonly asset: string | null;
  readonly amount: bigint | null;
  readonly authContextCount: number;
  readonly authTargets: readonly AllowedAuthInvocationTarget[];
  readonly validatedAt: number;
}

function scValToBigInt(val: DecodedScVal): bigint | null {
  switch (val.type) {
    case 'u32':
    case 'i32':
      return BigInt(val.value);
    case 'u64':
    case 'i64':
    case 'u128':
    case 'i128':
      return val.value;
    default:
      return null;
  }
}

function scValsEqual(a: DecodedScVal, b: DecodedScVal): boolean {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'void':
    case 'contract_instance':
    case 'ledger_key_contract_instance':
    case 'executable_tag':
      return true;
    case 'bool':
    case 'u32':
    case 'i32':
    case 'u64':
    case 'i64':
    case 'timepoint':
    case 'duration':
    case 'u128':
    case 'i128':
    case 'string':
    case 'symbol':
    case 'address':
      return a.value === (b as typeof a).value;
    case 'u256':
    case 'i256':
    case 'bytes':
      return a.hex === (b as typeof a).hex;
    case 'error':
      return a.errorType === (b as typeof a).errorType && a.code === (b as typeof a).code;
    case 'ledger_key_nonce':
      return a.nonce === (b as typeof a).nonce;
    case 'vec': {
      const bv = (b as typeof a).values;
      if (a.values === null || bv === null) return a.values === bv;
      return a.values.length === bv.length && a.values.every((item, idx) => scValsEqual(item, bv[idx]));
    }
    case 'map': {
      const be = (b as typeof a).entries;
      if (a.entries === null || be === null) return a.entries === be;
      return (
        a.entries.length === be.length &&
        a.entries.every(
          (entry, idx) => scValsEqual(entry.key, be[idx].key) && scValsEqual(entry.val, be[idx].val),
        )
      );
    }
  }
}

function collectAndVerifyAuthInvocation(
  invocation: DecodedAuthorizedInvocation,
  allowedTargetKeys: Set<string>,
  collected: AllowedAuthInvocationTarget[],
  pactId: string | undefined,
): void {
  if (invocation.fn.kind !== 'contract_fn') {
    fail(
      'UNEXPECTED_AUTH_CONTEXT',
      'Unexpected contract-creation authorization invocation in provider transaction.',
      { pactId: pactId ?? null },
    );
  }
  const target: AllowedAuthInvocationTarget = {
    contractAddress: invocation.fn.contractAddress,
    functionName: invocation.fn.functionName,
  };
  const key = `${target.contractAddress}:${target.functionName}`;
  if (!allowedTargetKeys.has(key)) {
    fail(
      'UNEXPECTED_AUTH_CONTEXT',
      `Unexpected Soroban authorization target "${target.functionName}" on contract ${target.contractAddress}.`,
      {
        pactId: pactId ?? null,
        contractAddress: target.contractAddress,
        functionName: target.functionName,
      },
    );
  }
  collected.push(target);

  for (const sub of invocation.subInvocations) {
    collectAndVerifyAuthInvocation(sub, allowedTargetKeys, collected, pactId);
  }
}

/**
 * Decodes and strictly validates an unsigned provider transaction envelope XDR
 * against the caller's exact payment intent before signing or submission.
 */
export function validateUnsignedProviderTransaction(
  envelopeXdr: string,
  expected: ExpectedTransactionIntent,
): ValidatedUnsignedTransaction {
  assertNoSecretMaterial(expected, 'expected transaction intent');

  const networkPassphrase =
    expected.networkPassphrase ?? expectedNetworkPassphrase(expected.network);
  if (
    expected.network !== 'custom' &&
    networkPassphrase !== expectedNetworkPassphrase(expected.network)
  ) {
    fail('NETWORK_MISMATCH', 'Configured network passphrase does not match network.', {
      pactId: expected.pactId ?? null,
      network: expected.network,
    });
  }

  if (!isValidAccountAddress(expected.sourceAccount)) {
    fail('SIGNER_AUTHORITY_INVALID', 'Expected sourceAccount is not a valid G... account.', {
      pactId: expected.pactId ?? null,
    });
  }

  if (expected.maxFeeStroops <= 0n) {
    fail('INVALID_REQUEST', 'maxFeeStroops must be positive.', {
      pactId: expected.pactId ?? null,
    });
  }

  const decoded = decodeUnsignedTransactionEnvelope(envelopeXdr);
  const pactDetails = { pactId: expected.pactId ?? null };

  // Reject any unsupported operation immediately (before accessing trailing fields).
  if (decoded.operations.length === 0) {
    fail('MALFORMED_TRANSACTION', 'Provider transaction contains zero operations.', pactDetails);
  }
  if (decoded.operations.length !== 1) {
    fail(
      'EXTRA_OPERATIONS',
      `Provider transaction must contain exactly 1 operation; received ${decoded.operations.length}.`,
      { ...pactDetails, operationCount: decoded.operations.length },
    );
  }
  const op = decoded.operations[0];
  if (op.body.kind === 'unsupported') {
    fail(
      'EXTRA_OPERATIONS',
      `Provider transaction uses unsupported or disallowed operation type ${op.body.opType}.`,
      { ...pactDetails, opType: op.body.opType },
    );
  }

  // 1. Unsigned & signer-condition checks
  if (expected.requireUnsigned !== false && decoded.signatureCount > 0) {
    fail(
      'UNEXPECTED_AUTH_CONTEXT',
      'Provider transaction envelope must be unsigned prior to user signing.',
      { ...pactDetails, signatureCount: decoded.signatureCount },
    );
  }
  if (expected.forbidExtraSigners !== false && decoded.extraSignerCount > 0) {
    fail(
      'UNEXPECTED_AUTH_CONTEXT',
      'Provider transaction specifies unexpected extraSigners preconditions.',
      { ...pactDetails, extraSignerCount: decoded.extraSignerCount },
    );
  }

  // 2. Source account & muxed-account spoofing check
  if (expected.forbidMuxedAccounts !== false && decoded.sourceAccount.muxedId !== null) {
    fail(
      'SIGNER_AUTHORITY_INVALID',
      'Muxed transaction source account is not allowed for this payment intent.',
      pactDetails,
    );
  }
  if (decoded.sourceAccount.accountId !== expected.sourceAccount) {
    fail(
      'SIGNER_AUTHORITY_INVALID',
      'Provider transaction source account does not match expected signer.',
      pactDetails,
    );
  }

  // 3. Sequence & replay checks
  if (decoded.sequence <= 0n) {
    fail('SEQUENCE_MISMATCH', 'Provider transaction sequence number must be positive.', pactDetails);
  }
  if (expected.expectedSequence !== undefined && decoded.sequence !== expected.expectedSequence) {
    fail(
      'SEQUENCE_MISMATCH',
      `Provider transaction sequence ${decoded.sequence.toString(10)} does not match expected ${expected.expectedSequence.toString(10)}.`,
      pactDetails,
    );
  }
  if (expected.isSequenceConsumed?.(decoded.sourceAccount.accountId, decoded.sequence)) {
    fail(
      'REPLAY_DETECTED',
      `Sequence ${decoded.sequence.toString(10)} has already been consumed.`,
      { ...pactDetails, sequence: decoded.sequence.toString(10) },
    );
  }

  // 4. Timebounds & optional ledger bounds
  const maxTimeoutSeconds = expected.maxTimeoutSeconds ?? DEFAULT_MAX_TIMEOUT_SECONDS;
  if (
    decoded.minTime === null ||
    decoded.maxTime === null ||
    !Number.isInteger(decoded.minTime) ||
    !Number.isInteger(decoded.maxTime) ||
    decoded.minTime < 0 ||
    decoded.maxTime <= 0 ||
    decoded.maxTime < decoded.minTime ||
    expected.nowSeconds < decoded.minTime ||
    expected.nowSeconds > decoded.maxTime ||
    decoded.maxTime - expected.nowSeconds > maxTimeoutSeconds
  ) {
    fail(
      'TRANSACTION_TIMEOUT',
      'Provider transaction timebounds are missing, expired, inverted, or exceed the allowed timeout window.',
      {
        ...pactDetails,
        minTime: decoded.minTime,
        maxTime: decoded.maxTime,
        nowSeconds: expected.nowSeconds,
      },
    );
  }
  if (
    expected.currentLedger !== undefined &&
    decoded.maxLedger !== null &&
    decoded.maxLedger > 0 &&
    expected.currentLedger > decoded.maxLedger
  ) {
    fail(
      'TRANSACTION_TIMEOUT',
      'Provider transaction ledgerBounds have expired.',
      { ...pactDetails, maxLedger: decoded.maxLedger, currentLedger: expected.currentLedger },
    );
  }

  // 5. Fee caps (inclusion + Soroban resource fee)
  if (decoded.feeStroops <= 0n || decoded.feeStroops > expected.maxFeeStroops) {
    fail(
      'FEE_LIMIT_EXCEEDED',
      `Provider transaction fee ${decoded.feeStroops.toString(10)} stroops exceeds allowed cap ${expected.maxFeeStroops.toString(10)}.`,
      {
        ...pactDetails,
        feeStroops: decoded.feeStroops.toString(10),
        maxFeeStroops: expected.maxFeeStroops.toString(10),
      },
    );
  }
  if (decoded.resourceFeeStroops !== null) {
    if (decoded.resourceFeeStroops < 0n) {
      fail('FEE_LIMIT_EXCEEDED', 'Provider transaction resourceFee cannot be negative.', pactDetails);
    }
    if (decoded.resourceFeeStroops > decoded.feeStroops) {
      fail(
        'FEE_LIMIT_EXCEEDED',
        'Provider transaction resourceFee exceeds total declared fee.',
        pactDetails,
      );
    }
    if (
      expected.maxResourceFeeStroops !== undefined &&
      decoded.resourceFeeStroops > expected.maxResourceFeeStroops
    ) {
      fail(
        'FEE_LIMIT_EXCEEDED',
        `Provider transaction resourceFee ${decoded.resourceFeeStroops.toString(10)} stroops exceeds cap ${expected.maxResourceFeeStroops.toString(10)}.`,
        pactDetails,
      );
    }
  }

  // 6. Per-operation source override check
  const expectedOpSource = expected.expectedOperation.sourceAccount ?? null;
  if (op.sourceAccount !== null) {
    if (expected.forbidMuxedAccounts !== false && op.sourceAccount.muxedId !== null) {
      fail('SIGNER_AUTHORITY_INVALID', 'Muxed operation source account is not allowed.', pactDetails);
    }
    if (expectedOpSource === null || op.sourceAccount.accountId !== expectedOpSource) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        'Provider transaction overrides operation sourceAccount unexpectedly.',
        pactDetails,
      );
    }
  } else if (expectedOpSource !== null && expectedOpSource !== expected.sourceAccount) {
    fail(
      'SIGNER_AUTHORITY_INVALID',
      'Provider transaction is missing expected operation sourceAccount override.',
      pactDetails,
    );
  }

  // 7. Compute canonical Stellar transaction hash & optional hash match
  const transactionHash = computeTransactionHash(decoded.rawTxBytes, networkPassphrase);
  if (
    expected.expectedTransactionHash !== undefined &&
    transactionHash !== expected.expectedTransactionHash.toLowerCase()
  ) {
    fail(
      'NETWORK_MISMATCH',
      'Decoded transaction hash does not match expected canonical hash for this network and intent.',
      pactDetails,
    );
  }

  // 8. Operation-specific semantic checks & authorization context enforcement
  let contractAddress: string | null = null;
  let functionName: string | null = null;
  let recipient: string | null = null;
  let assetLabel: string | null = null;
  let amount: bigint | null = null;
  let authContextCount = 0;
  const authTargets: AllowedAuthInvocationTarget[] = [];

  if (expected.expectedOperation.kind === 'payment') {
    if (op.body.kind !== 'payment') {
      fail(
        'MALFORMED_TRANSACTION',
        `Expected payment operation; provider returned "${op.body.kind}".`,
        pactDetails,
      );
    }
    if (expected.forbidMuxedAccounts !== false && op.body.destination.muxedId !== null) {
      fail('RECIPIENT_MISMATCH', 'Muxed payment destination is not allowed.', pactDetails);
    }
    if (op.body.destination.accountId !== expected.expectedOperation.destination) {
      fail('RECIPIENT_MISMATCH', 'Provider payment destination does not match expected recipient.', pactDetails);
    }
    if (assetKey(op.body.asset) !== assetKey(expected.expectedOperation.asset)) {
      fail('ASSET_MISMATCH', 'Provider payment asset or issuer does not match expected asset.', pactDetails);
    }
    if (op.body.amount <= 0n || op.body.amount !== expected.expectedOperation.amount) {
      fail('AMOUNT_MISMATCH', 'Provider payment amount does not match exact expected amount.', pactDetails);
    }
    recipient = op.body.destination.accountId;
    assetLabel = assetKey(op.body.asset);
    amount = op.body.amount;
  } else if (expected.expectedOperation.kind === 'restore_footprint') {
    if (op.body.kind !== 'restore_footprint') {
      fail(
        'MALFORMED_TRANSACTION',
        `Expected restore_footprint operation; provider returned "${op.body.kind}".`,
        pactDetails,
      );
    }
  } else {
    // invoke_contract
    if (op.body.kind === 'other_host_function') {
      fail(
        'EXTRA_OPERATIONS',
        `Provider transaction invokes disallowed host function type ${op.body.hostFnType}.`,
        pactDetails,
      );
    }
    if (op.body.kind !== 'invoke_contract') {
      fail(
        'MALFORMED_TRANSACTION',
        `Expected invoke_contract operation; provider returned "${op.body.kind}".`,
        pactDetails,
      );
    }

    const expOp = expected.expectedOperation;
    if (!isValidContractAddress(expOp.contractAddress)) {
      fail('CONTRACT_MISMATCH', 'Expected contract address is not a valid C... contract ID.', pactDetails);
    }
    if (op.body.contractAddress !== expOp.contractAddress) {
      fail(
        'CONTRACT_MISMATCH',
        'Provider transaction targets a different contract address than expected.',
        { ...pactDetails, expectedContract: expOp.contractAddress, observedContract: op.body.contractAddress },
      );
    }
    if (op.body.functionName !== expOp.functionName) {
      fail(
        'MALFORMED_TRANSACTION',
        `Provider transaction calls "${op.body.functionName}" instead of expected "${expOp.functionName}".`,
        pactDetails,
      );
    }

    if (expOp.expectedArgs !== undefined) {
      if (op.body.args.length !== expOp.expectedArgs.length) {
        fail(
          'MALFORMED_TRANSACTION',
          `Contract argument count mismatch: expected ${expOp.expectedArgs.length}, received ${op.body.args.length}.`,
          pactDetails,
        );
      }
      for (let i = 0; i < expOp.expectedArgs.length; i += 1) {
        if (!scValsEqual(op.body.args[i], expOp.expectedArgs[i])) {
          fail(
            'MALFORMED_TRANSACTION',
            `Contract argument at index ${i} does not match expected value.`,
            { ...pactDetails, argIndex: i },
          );
        }
      }
    }

    if (expOp.recipient !== undefined) {
      const idx = expOp.recipientArgIndex ?? -1;
      const arg = op.body.args[idx];
      if (!arg || arg.type !== 'address' || arg.value !== expOp.recipient) {
        fail(
          'RECIPIENT_MISMATCH',
          'Contract invocation recipient argument does not match expected recipient.',
          pactDetails,
        );
      }
      recipient = arg.value;
    }

    if (expOp.assetContractAddress !== undefined) {
      const idx = expOp.assetArgIndex ?? -1;
      const arg = op.body.args[idx];
      if (!arg || arg.type !== 'address' || arg.value !== expOp.assetContractAddress) {
        fail(
          'ASSET_MISMATCH',
          'Contract invocation asset contract argument does not match expected asset.',
          pactDetails,
        );
      }
      assetLabel = arg.value;
    }

    if (expOp.amount !== undefined) {
      const idx = expOp.amountArgIndex ?? -1;
      const arg = op.body.args[idx];
      const decodedAmount = arg ? scValToBigInt(arg) : null;
      if (decodedAmount === null || decodedAmount <= 0n || decodedAmount !== expOp.amount) {
        fail(
          'AMOUNT_MISMATCH',
          'Contract invocation amount argument does not match exact expected amount.',
          pactDetails,
        );
      }
      amount = decodedAmount;
    }

    // Validate every SorobanAuthorizationEntry and recursive sub-invocation tree.
    const allowedSigners = new Set(expected.allowedAuthSigners ?? [expected.sourceAccount]);
    const allowedTargets = expected.allowedAuthTargets ?? [
      { contractAddress: expOp.contractAddress, functionName: expOp.functionName },
    ];
    const allowedTargetKeys = new Set(
      allowedTargets.map((t) => `${t.contractAddress}:${t.functionName}`),
    );
    const seenAuthNonces = new Set<string>();

    authContextCount = op.body.auth.length;
    for (const auth of op.body.auth) {
      if (auth.credentialType === 'source_account') {
        if (!allowedSigners.has(decoded.sourceAccount.accountId)) {
          fail(
            'UNEXPECTED_AUTH_CONTEXT',
            'Source-account authorization context is not permitted.',
            pactDetails,
          );
        }
      } else {
        if (!auth.address || !allowedSigners.has(auth.address)) {
          fail(
            'UNEXPECTED_AUTH_CONTEXT',
            'Soroban authorization entry references an unexpected signer address.',
            pactDetails,
          );
        }
        if (auth.hasDelegates) {
          fail(
            'UNEXPECTED_AUTH_CONTEXT',
            'Delegated Soroban authorization credentials are not permitted.',
            pactDetails,
          );
        }
        if (expected.requireUnsigned !== false && auth.hasSignature) {
          fail(
            'UNEXPECTED_AUTH_CONTEXT',
            'Soroban authorization entry already contains a pre-filled signature.',
            pactDetails,
          );
        }
        if (
          expected.currentLedger !== undefined &&
          auth.signatureExpirationLedger !== null &&
          auth.signatureExpirationLedger < expected.currentLedger
        ) {
          fail(
            'TRANSACTION_TIMEOUT',
            'Soroban authorization entry signatureExpirationLedger has expired.',
            pactDetails,
          );
        }
        const nonceKey = `${auth.address}:${auth.nonce?.toString(10) ?? ''}`;
        if (seenAuthNonces.has(nonceKey)) {
          fail(
            'REPLAY_DETECTED',
            'Duplicate Soroban authorization nonce detected in provider transaction.',
            pactDetails,
          );
        }
        seenAuthNonces.add(nonceKey);
      }

      collectAndVerifyAuthInvocation(auth.rootInvocation, allowedTargetKeys, authTargets, expected.pactId);
    }

    contractAddress = op.body.contractAddress;
    functionName = op.body.functionName;
  }

  return {
    transactionHash,
    network: expected.network,
    sourceAccount: decoded.sourceAccount.accountId,
    sequence: decoded.sequence,
    feeStroops: decoded.feeStroops,
    resourceFeeStroops: decoded.resourceFeeStroops,
    minTime: decoded.minTime,
    maxTime: decoded.maxTime,
    operationCount: decoded.operations.length,
    operationKind: op.body.kind,
    contractAddress,
    functionName,
    recipient,
    asset: assetLabel,
    amount,
    authContextCount,
    authTargets,
    validatedAt: expected.nowSeconds,
  };
}

/**
 * Builds a `SettlementEnvelopeVerifier` for `IdempotentSettlementExecutor` (PACT-036)
 * that decodes and validates `tx.envelopeXdr` before signing.
 */
export function createXdrSettlementEnvelopeVerifier(options: {
  getNowSeconds: () => number;
  allowedAuthTargets?: (tx: {
    contractAddress: string;
    method: string;
  }) => readonly AllowedAuthInvocationTarget[];
  maxTimeoutSeconds?: number;
  currentLedger?: () => number | undefined;
}): SettlementEnvelopeVerifier {
  return {
    verify(tx, authorization, pact) {
      if (!tx.envelopeXdr) {
        fail('MALFORMED_TRANSACTION', 'Missing envelopeXdr for XDR verification.', {
          pactId: pact.pactId,
        });
      }
      validateUnsignedProviderTransaction(tx.envelopeXdr, {
        pactId: pact.pactId,
        network: tx.network,
        networkPassphrase: tx.networkPassphrase,
        sourceAccount: tx.sourceAccount,
        expectedSequence: tx.sequence,
        nowSeconds: options.getNowSeconds(),
        maxTimeoutSeconds: options.maxTimeoutSeconds,
        currentLedger: options.currentLedger?.(),
        maxFeeStroops: tx.maxNetworkFeeStroops,
        expectedTransactionHash: tx.transactionHash,
        allowedAuthSigners: [authorization.buyer],
        allowedAuthTargets: options.allowedAuthTargets
          ? options.allowedAuthTargets({ contractAddress: tx.contractAddress, method: tx.method })
          : [{ contractAddress: tx.contractAddress, functionName: tx.method }],
        expectedOperation: {
          kind: 'invoke_contract',
          contractAddress: tx.contractAddress,
          functionName: tx.method,
        },
      });
    },
  };
}

/**
 * Builds a `ReleaseEnvelopeVerifier` for `ReleaseAuthorizer` (PACT-035)
 * that decodes and validates `tx.envelopeXdr` before signing.
 */
export function createXdrReleaseEnvelopeVerifier(options: {
  getNowSeconds: () => number;
  allowedAuthTargets?: (tx: {
    contractAddress: string;
    method: string;
  }) => readonly AllowedAuthInvocationTarget[];
  maxTimeoutSeconds?: number;
  currentLedger?: () => number | undefined;
}): ReleaseEnvelopeVerifier {
  return {
    verify(tx, authorization, pact) {
      if (!tx.envelopeXdr) {
        fail('MALFORMED_TRANSACTION', 'Missing envelopeXdr for XDR verification.', {
          pactId: pact.pactId,
        });
      }
      validateUnsignedProviderTransaction(tx.envelopeXdr, {
        pactId: pact.pactId,
        network: tx.network,
        networkPassphrase: tx.networkPassphrase,
        sourceAccount: tx.sourceAccount,
        expectedSequence: tx.sequence,
        nowSeconds: options.getNowSeconds(),
        maxTimeoutSeconds: options.maxTimeoutSeconds,
        currentLedger: options.currentLedger?.(),
        maxFeeStroops: tx.maxNetworkFeeStroops,
        expectedTransactionHash: tx.transactionHash,
        allowedAuthSigners: [authorization.buyer],
        allowedAuthTargets: options.allowedAuthTargets
          ? options.allowedAuthTargets({ contractAddress: tx.contractAddress, method: tx.method })
          : [{ contractAddress: tx.contractAddress, functionName: tx.method }],
        expectedOperation: {
          kind: 'invoke_contract',
          contractAddress: tx.contractAddress,
          functionName: tx.method,
        },
      });
    },
  };
}
