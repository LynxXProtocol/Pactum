/**
 * Canonical encoding, hashing, and the Soroban ABI encoders for the authority
 * registry contract. These are the deterministic, cross-runtime primitives the
 * whole state machine (and the on-chain contract) depend on.
 */
import { describe, expect, it } from 'vitest';
import { Keypair, xdr } from '@stellar/stellar-sdk';
import {
  AUTHORITY_CONTRACT_METHODS,
  AUTHORITY_DOMAIN,
  buildChallengeBytes,
  canonicalize,
  encodeEnrollCredentialArgs,
  encodeRecoverAuthorityArgs,
  encodeRevokeCredentialArgs,
  genesisHash,
  sha256Hex,
  toHex,
} from '../src/index';
import { newAccount } from './helpers';

describe('canonical encoding and hashing', () => {
  it('canonicalizes irrespective of key order', () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalize({ b: 1, a: 2 })).toBe(canonicalize({ a: 2, b: 1 }));
  });

  it('matches the SHA-256 empty-input vector', async () => {
    expect(await sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('binds the proof role into the challenge bytes', () => {
    const base = {
      account: 'GDUMMY',
      operation: 'enroll' as const,
      operationId: 'op',
      nonce: 1,
      authorityVersion: 0,
      payloadHash: 'payload',
    };
    const possession = buildChallengeBytes({ ...base, proof: 'possession' });
    const authorization = buildChallengeBytes({ ...base, proof: 'authorization' });
    expect(toHex(possession)).not.toBe(toHex(authorization));
    expect(toHex(possession)).toContain(
      toHex(new TextEncoder().encode(`${AUTHORITY_DOMAIN}\naccount=GDUMMY`)),
    );
  });

  it('produces a stable, account-specific genesis hash', async () => {
    expect(await genesisHash('GABC')).toBe(await genesisHash('GABC'));
    expect(await genesisHash('GABC')).not.toBe(await genesisHash('GDEF'));
  });
});

describe('Soroban ABI encoders', () => {
  const account = newAccount();
  const publicKey = Keypair.random().publicKey();

  it('exposes the agreed contract method names', () => {
    expect(AUTHORITY_CONTRACT_METHODS).toEqual({
      enroll: 'enroll_credential',
      revoke: 'revoke_credential',
      recover: 'recover_authority',
    });
  });

  it('encodes enroll_credential arguments', () => {
    const args = encodeEnrollCredentialArgs({
      account,
      credentialId: 'cred-1',
      publicKey,
      role: 'backup',
      authorityVersion: 2,
      operationId: 'op-2',
    });
    expect(args).toHaveLength(6);
    args.forEach((arg) => {
      expect(arg).toBeInstanceOf(xdr.ScVal);
      expect(() => arg.toXDR()).not.toThrow();
    });
  });

  it('encodes revoke_credential arguments', () => {
    const args = encodeRevokeCredentialArgs({
      account,
      credentialId: 'cred-1',
      authorityVersion: 3,
      operationId: 'op-3',
    });
    expect(args).toHaveLength(4);
    args.forEach((arg) => expect(arg).toBeInstanceOf(xdr.ScVal));
  });

  it('encodes recover_authority arguments with a lost-credential vector', () => {
    const args = encodeRecoverAuthorityArgs({
      account,
      lostCredentialIds: ['cred-1', 'cred-2'],
      newCredentialId: 'cred-3',
      newPublicKey: publicKey,
      authorityVersion: 4,
      operationId: 'op-4',
    });
    expect(args).toHaveLength(6);
    args.forEach((arg) => expect(arg).toBeInstanceOf(xdr.ScVal));
  });

  it('rejects a malformed account address', () => {
    expect(() =>
      encodeEnrollCredentialArgs({
        account: 'not-a-stellar-key',
        credentialId: 'cred-1',
        publicKey,
        role: 'backup',
        authorityVersion: 0,
        operationId: 'op',
      }),
    ).toThrow(/Ed25519 public key/);
  });

  it('rejects an empty lost-credential list', () => {
    expect(() =>
      encodeRecoverAuthorityArgs({
        account,
        lostCredentialIds: [],
        newCredentialId: 'cred-3',
        newPublicKey: publicKey,
        authorityVersion: 0,
        operationId: 'op',
      }),
    ).toThrow(/at least one lost credential/);
  });
});
