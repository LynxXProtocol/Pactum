import { createHash } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import {
  PUBLIC_NETWORK_PASSPHRASE,
  STANDALONE_NETWORK_PASSPHRASE,
  TESTNET_NETWORK_PASSPHRASE,
  type PrivateQueryCacheAdapter,
} from '../../src/index';

function deriveFixtureAddress(label: string): string {
  const seed = createHash('sha256').update(`pactum:pact-064:${label}`).digest();
  return Keypair.fromRawEd25519Seed(seed).publicKey();
}

/** Deterministic Stellar testnet public keys (no real funds or secrets). */
export const SESSION_FIXTURE_ACCOUNTS = Object.freeze({
  alice: deriveFixtureAddress('alice'),
  bob: deriveFixtureAddress('bob'),
  charlie: deriveFixtureAddress('charlie'),
});

export const SESSION_FIXTURE_NETWORKS = Object.freeze({
  testnet: Object.freeze({
    network: 'TESTNET',
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
  }),
  standalone: Object.freeze({
    network: 'STANDALONE',
    networkPassphrase: STANDALONE_NETWORK_PASSPHRASE,
  }),
  public: Object.freeze({
    network: 'PUBLIC',
    networkPassphrase: PUBLIC_NETWORK_PASSPHRASE,
  }),
  futurenet: Object.freeze({
    network: 'FUTURENET',
    networkPassphrase: 'Test SDF Future Network ; October 2022',
  }),
  spoofedTestnetWithMainnetPassphrase: Object.freeze({
    network: 'TESTNET',
    networkPassphrase: PUBLIC_NETWORK_PASSPHRASE,
  }),
});

export const SESSION_FIXTURE_ASSETS = Object.freeze({
  allowed: Object.freeze([
    'native',
    'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  ]),
  native: 'native',
  testnetUsdc: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  unsupported: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
});

export interface RecordedQueryCall {
  readonly op: 'cancel' | 'remove' | 'invalidate';
  readonly queryKey: readonly unknown[];
}

export function createRecordingQueryCache(): {
  cache: PrivateQueryCacheAdapter;
  calls: RecordedQueryCall[];
} {
  const calls: RecordedQueryCall[] = [];
  const cache: PrivateQueryCacheAdapter = {
    async cancelQueries({ queryKey }) {
      calls.push({ op: 'cancel', queryKey });
    },
    removeQueries({ queryKey }) {
      calls.push({ op: 'remove', queryKey });
    },
    async invalidateQueries({ queryKey }) {
      calls.push({ op: 'invalidate', queryKey });
    },
  };
  return { cache, calls };
}
