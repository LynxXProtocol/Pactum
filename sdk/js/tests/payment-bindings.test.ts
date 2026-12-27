// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { PactBridgeBindings, RegistryBindings } from '../src/payments/index.js';
import { CommitmentStatus } from '../src/types.js';
import {
  decodeCommitment,
  decodeCommitmentStatus,
  encodeAddress,
  encodeBytes32,
  encodeCommitmentStatus,
  encodeI128,
  encodeOptionAddress,
  encodeOptionU32,
  encodeProviderIdentity,
  encodeSymbol,
  encodeU32,
  encodeU64,
} from '../src/xdr.js';

const buyer = 'GDNVCDCT5S2BJUOH4TCRPLTZMI7D7J7MSCNLPDA6RU2WMEOSFFYW37YX';
const seller = 'GCBWC2IFYPUUL3RMECP3V4E2LAQHJIBHVI5ITCZIIQ2GPGGNBRBJGHI5';
const digest = 'ab'.repeat(32);

describe('generated payment contract bindings', () => {
  it('encodes Registry arguments in the pinned create_commitment order', () => {
    const call = RegistryBindings.create_commitment({
      issuer: buyer,
      counterparty: seller,
      terms_hash: digest,
      due_at: 1_800_000_000n,
      resolver_address: seller,
      oracle: undefined,
      schema_id: 7,
      attestors: [buyer],
      vote_threshold: 1,
    });

    expect(call.method).toBe('create_commitment');
    expect(call.args).toEqual([
      encodeAddress(buyer),
      encodeAddress(seller),
      encodeBytes32(digest),
      encodeU64(1_800_000_000n),
      encodeAddress(seller),
      encodeOptionAddress(undefined),
      encodeOptionU32(7),
      xdr.ScVal.scvVec([encodeAddress(buyer)]),
      encodeU32(1),
    ]);
  });

  it('uses Soroban symbolic enum variants and rejects unknown values', () => {
    const variants: Array<[CommitmentStatus, string]> = [
      [CommitmentStatus.Pending, 'Pending'],
      [CommitmentStatus.Fulfilled, 'Fulfilled'],
      [CommitmentStatus.Late, 'Late'],
      [CommitmentStatus.Breached, 'Breached'],
      [CommitmentStatus.Disputed, 'Disputed'],
    ];
    for (const [status, name] of variants) {
      expect(encodeCommitmentStatus(status).toXDR('base64')).toBe(
        xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]).toXDR('base64'),
      );
      expect(decodeCommitmentStatus([name])).toBe(status);
    }
    expect(() => encodeCommitmentStatus(99 as CommitmentStatus)).toThrow(/unknown status/);
    expect(() => decodeCommitmentStatus({ NotAStatus: null })).toThrow(/unrecognized/);
    expect(() => decodeCommitmentStatus({ Pending: null, Disputed: null })).toThrow(/unrecognized/);
  });

  it('decodes the Registry packed counters and resolver fields from its contract struct', () => {
    const counters = 2n | (1n << 16n) | (3n << 32n) | (4n << 48n);
    const commitment = xdr.ScVal.scvMap(
      [
        ['id', encodeU64(15n)],
        ['issuer', encodeAddress(buyer)],
        ['counterparty', encodeAddress(seller)],
        ['terms_hash', encodeBytes32(digest)],
        ['due_at', encodeU64(1_800_000_000n)],
        ['status', encodeCommitmentStatus(CommitmentStatus.Pending)],
        ['created_at', encodeU64(1_700_000_000n)],
        ['attested_at', xdr.ScVal.scvVoid()],
        ['resolver_address', encodeAddress(seller)],
        ['oracle', xdr.ScVal.scvVoid()],
        ['schema_id', xdr.ScVal.scvVoid()],
        ['attestors', xdr.ScVal.scvVec([])],
        ['counters', encodeU64(counters)],
      ].map(
        ([name, value]) =>
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol(name as string),
            val: value as xdr.ScVal,
          }),
      ),
    );

    expect(decodeCommitment(commitment)).toMatchObject({
      id: 15n,
      resolverAddress: seller,
      oracle: null,
      schemaId: null,
      counters,
      milestoneCount: 2,
      milestonesAttested: 1,
      lateMilestones: 3,
      threshold: 4,
    });
  });

  it('encodes PactBridge provider metadata and binding arguments with contract scalar types', () => {
    const providerCall = PactBridgeBindings.register_provider({
      provider: buyer,
      version: 3,
      code_hash: digest,
      immutable: true,
    });
    expect(providerCall.method).toBe('register_provider');
    expect(providerCall.args).toEqual([
      encodeAddress(buyer),
      encodeU32(3),
      encodeBytes32(digest),
      xdr.ScVal.scvBool(true),
    ]);

    const bindingCall = PactBridgeBindings.bind_escrow_v2({
      pact_id: 15n,
      network: 'testnet',
      escrow_address: seller,
      buyer,
      seller,
      asset: buyer,
      amount: 25_000_000n,
      terms_digest: digest,
      identity: { provider: seller, version: 3, code_hash: digest },
    });
    expect(bindingCall.method).toBe('bind_escrow_v2');
    expect(bindingCall.args).toEqual([
      encodeU64(15n),
      encodeSymbol('testnet'),
      encodeAddress(seller),
      encodeAddress(buyer),
      encodeAddress(seller),
      encodeAddress(buyer),
      encodeI128(25_000_000n),
      encodeBytes32(digest),
      encodeProviderIdentity({ provider: seller, version: 3, code_hash: digest }),
    ]);
    expect(scValToNative(bindingCall.args[8]).version).toBe(3);
    expect(scValToNative(bindingCall.args[0])).toBe(15n);
  });

  it('rejects invalid scalar boundaries instead of truncating or defaulting', () => {
    expect(() => encodeBytes32('z'.repeat(64))).toThrow(/hexadecimal/);
    expect(() => encodeU32(1.5)).toThrow(/integer/);
    expect(() => encodeU64(-1n)).toThrow(/2\^64/);
    expect(() => encodeI128(1n << 127n)).toThrow(/128-bit/);
  });

  it('keeps generated bindings reproducible from the checked-in ABI fixture', () => {
    const script = fileURLToPath(
      new URL('../scripts/generate-payment-bindings.mjs', import.meta.url),
    );
    const result = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('source-interface fixture');
  });
});
