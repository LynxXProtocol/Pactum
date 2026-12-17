/**
 * Soroban ABI encoders for the authority-registry contract methods.
 *
 * The registry contract that persists authority state is owned by PACT-056. This
 * module is the *only* place PACT-057 depends on its shape, and it encodes the
 * agreed interface as `xdr.ScVal[]` so the frontend submission path
 * (`frontend/src/lib/sorobanTxHelpers.ts`) can pass them straight to
 * `submitGenericSorobanTx`. No local state is trusted here: the contract is
 * expected to re-derive authority from its own storage before applying anything.
 *
 * Agreed interface (see docs/wallet-recovery.md):
 *
 *   enroll_credential(
 *     account: Address,
 *     credential_id: Bytes,
 *     public_key: Bytes,
 *     role: Symbol,
 *     authority_version: u32,
 *     operation_id: Bytes,
 *   )
 *
 *   revoke_credential(
 *     account: Address,
 *     credential_id: Bytes,
 *     authority_version: u32,
 *     operation_id: Bytes,
 *   )
 *
 *   recover_authority(
 *     account: Address,
 *     lost_credential_ids: Vec<Bytes>,
 *     new_credential_id: Bytes,
 *     new_public_key: Bytes,
 *     authority_version: u32,
 *     operation_id: Bytes,
 *   )
 *
 * Contract requirements the encoders assume:
 *   1. idempotent on `operation_id`,
 *   2. rejects any authorizer whose on-chain status is not `active`,
 *   3. rejects a request whose `authority_version` != the stored version.
 */
import { Address, StrKey, xdr } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';
import { AuthorityError } from './errors';
import type { CredentialRole } from './types';

export const AUTHORITY_CONTRACT_METHODS = {
  enroll: 'enroll_credential',
  revoke: 'revoke_credential',
  recover: 'recover_authority',
} as const;

/** Credential ids are opaque strings; they are committed as UTF-8 bytes. */
function credentialIdBytes(credentialId: string): Buffer {
  if (typeof credentialId !== 'string' || credentialId.length === 0) {
    throw new AuthorityError('INVALID_CREDENTIAL', 'Credential id must be a non-empty string.');
  }
  return Buffer.from(credentialId, 'utf8');
}

function accountAddress(account: string): xdr.ScVal {
  if (!StrKey.isValidEd25519PublicKey(account)) {
    throw new AuthorityError('INVALID_ACCOUNT', 'Account must be a Stellar Ed25519 public key.', {
      account,
    });
  }
  return Address.fromString(account).toScVal();
}

function publicKeyBytes(publicKey: string): xdr.ScVal {
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new AuthorityError('INVALID_CREDENTIAL', 'Public key must be a Stellar Ed25519 key.', {
      publicKey,
    });
  }
  return xdr.ScVal.scvBytes(Buffer.from(StrKey.decodeEd25519PublicKey(publicKey)));
}

function versionArg(authorityVersion: number): xdr.ScVal {
  if (!Number.isInteger(authorityVersion) || authorityVersion < 0) {
    throw new AuthorityError('CHALLENGE_MISMATCH', 'authorityVersion must be a non-negative int.', {
      authorityVersion,
    });
  }
  return xdr.ScVal.scvU32(authorityVersion);
}

function operationIdArg(operationId: string): xdr.ScVal {
  if (typeof operationId !== 'string' || operationId.length === 0) {
    throw new AuthorityError('CHALLENGE_MISMATCH', 'operationId must be a non-empty string.');
  }
  return xdr.ScVal.scvBytes(Buffer.from(operationId, 'utf8'));
}

export interface EnrollCredentialArgsParams {
  account: string;
  credentialId: string;
  publicKey: string;
  role: CredentialRole;
  authorityVersion: number;
  operationId: string;
}

export function encodeEnrollCredentialArgs(params: EnrollCredentialArgsParams): xdr.ScVal[] {
  return [
    accountAddress(params.account),
    xdr.ScVal.scvBytes(credentialIdBytes(params.credentialId)),
    publicKeyBytes(params.publicKey),
    xdr.ScVal.scvSymbol(params.role),
    versionArg(params.authorityVersion),
    operationIdArg(params.operationId),
  ];
}

export interface RevokeCredentialArgsParams {
  account: string;
  credentialId: string;
  authorityVersion: number;
  operationId: string;
}

export function encodeRevokeCredentialArgs(params: RevokeCredentialArgsParams): xdr.ScVal[] {
  return [
    accountAddress(params.account),
    xdr.ScVal.scvBytes(credentialIdBytes(params.credentialId)),
    versionArg(params.authorityVersion),
    operationIdArg(params.operationId),
  ];
}

export interface RecoverAuthorityArgsParams {
  account: string;
  lostCredentialIds: string[];
  newCredentialId: string;
  newPublicKey: string;
  authorityVersion: number;
  operationId: string;
}

export function encodeRecoverAuthorityArgs(params: RecoverAuthorityArgsParams): xdr.ScVal[] {
  if (!Array.isArray(params.lostCredentialIds) || params.lostCredentialIds.length === 0) {
    throw new AuthorityError(
      'UNKNOWN_CREDENTIAL',
      'Recovery must name at least one lost credential.',
    );
  }
  return [
    accountAddress(params.account),
    xdr.ScVal.scvVec(params.lostCredentialIds.map((id) => xdr.ScVal.scvBytes(credentialIdBytes(id)))),
    xdr.ScVal.scvBytes(credentialIdBytes(params.newCredentialId)),
    publicKeyBytes(params.newPublicKey),
    versionArg(params.authorityVersion),
    operationIdArg(params.operationId),
  ];
}
