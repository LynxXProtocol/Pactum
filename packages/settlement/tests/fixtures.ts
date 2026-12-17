/**
 * Deterministic settlement fixtures.
 *
 * Nothing here touches the network. The addresses are real StrKey encodings
 * derived from fixed seeds, the contract id is the deployed testnet registry the
 * SDK points at, and every digest is a sha256 of a literal byte string quoted
 * below, so a failing test can be re-derived by hand.
 *
 * Dependency boundary: PACT-031 (#481) owns the escrow binding that produces
 * `fundingState`, PACT-008 (#405) owns the accepted policy document, and
 * PACT-038 (#486) owns the dispute freeze that produces `lifecycle: 'frozen'`.
 * The fixtures supply those states directly instead of re-implementing them.
 */
import { sha256Hex, toBytes } from '../src/canonical.js';
import type { PactSnapshot, PolicyReader, PactReader, SettlementPolicy } from '../src/types.js';

/** Deployed testnet registry used by the JS SDK (`DEFAULT_CONTRACT_ID`). */
export const TESTNET_REGISTRY_CONTRACT = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';

/** Pinned public Stellar testnet ledger snapshot (https://soroban-testnet.stellar.org). */
export const TESTNET_PINNED_LEDGER = 6_292_302;
export const TESTNET_PINNED_LEDGER_CLOSE_TIME = 1_797_485_164;
export const TESTNET_USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

/** Fixture escrow address (PACT-031 binds the real one). */
export const FIXTURE_ESCROW = 'CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT';

export const FIXTURE_BUYER = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
export const FIXTURE_SELLER = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
export const FIXTURE_ARBITRATOR = 'GBIK5TVK5VT3SR6QPV37RYVQWVP6HDALZXX3NHHR45V7HRTX7XUXJJAI';
export const FIXTURE_OUTSIDER = 'GAVPK5AYGCPM5CESQQUJJCNLUSGW3UZEYAZM4TRX6B6LTNA7CJY6BLGH';

/** Canonical due time used by every fixture: 2026-12-20T00:00:00Z. */
export const FIXTURE_DUE_AT = 1_797_446_400;
/** Deterministic "now" before the due time. */
export const FIXTURE_NOW = FIXTURE_DUE_AT - 86_400;

/** Pinned artifact bytes and their sha256, used as known-answer vectors. */
export const DELIVERY_V1 = 'pactum-delivery-fixture-v1';
export const DELIVERY_V1_DIGEST =
  'e1ddaeb5dd72dbbfd7af094745f58b7679ebc6fe87ff4bfdfd3b5cae2c81341c';
export const DELIVERY_V2 = 'pactum-delivery-fixture-v2';
export const DELIVERY_V2_DIGEST =
  '499d9746ac1c5948edf23cff2e6b5c4f144a8b147cd9e69885d0d673dfdbdd19';
export const EVIDENCE_V1 = 'pactum-delivery-evidence-v1';
export const EVIDENCE_V1_DIGEST =
  'f3f401a301f680588bd9b78d306c57d5c42b97ca260ccdbba4ffc0f5d27b2065';

/** Sanity check that the quoted digests really are the digests of the bytes. */
export const FIXTURE_DIGESTS = Object.freeze({
  deliveryV1: sha256Hex(toBytes(DELIVERY_V1)),
  deliveryV2: sha256Hex(toBytes(DELIVERY_V2)),
  evidenceV1: sha256Hex(toBytes(EVIDENCE_V1)),
});

export const FIXTURE_TERMS_DIGEST = sha256Hex(toBytes('pactum-accepted-terms-fixture'));

export const DEFAULT_POLICY: SettlementPolicy = Object.freeze({
  policyId: 'policy.testnet.launch',
  version: 3,
  revisionLimit: 3,
  deadlineGraceSeconds: 259_200,
  supportedNetworks: Object.freeze(['testnet'] as const),
  supportedAssets: Object.freeze(['native']),
  remedies: Object.freeze(['refund', 'dispute'] as const),
});

export function makePolicy(overrides: Partial<SettlementPolicy> = {}): SettlementPolicy {
  return Object.freeze({ ...DEFAULT_POLICY, ...overrides });
}

export function makePact(overrides: Partial<PactSnapshot> = {}): PactSnapshot {
  return Object.freeze({
    pactId: 'pact-fixture-0001',
    network: 'testnet',
    asset: Object.freeze({ code: 'XLM', issuer: null }),
    amount: 25_000_000n,
    escrowAddress: FIXTURE_ESCROW,
    buyer: FIXTURE_BUYER,
    seller: FIXTURE_SELLER,
    termsDigest: FIXTURE_TERMS_DIGEST,
    dueAt: FIXTURE_DUE_AT,
    fundingState: 'funded',
    lifecycle: 'active',
    acceptedPolicyId: DEFAULT_POLICY.policyId,
    acceptedPolicyVersion: DEFAULT_POLICY.version,
    ...overrides,
  });
}

/** In-memory pact reader matching the `PactReader` boundary. */
export class FixturePactReader implements PactReader {
  private readonly pacts = new Map<string, PactSnapshot>();

  constructor(pacts: readonly PactSnapshot[] = [makePact()]) {
    for (const pact of pacts) {
      this.pacts.set(pact.pactId, pact);
    }
  }

  get(pactId: string): PactSnapshot | undefined {
    return this.pacts.get(pactId);
  }

  put(pact: PactSnapshot): void {
    this.pacts.set(pact.pactId, pact);
  }
}

/** In-memory policy reader matching the `PolicyReader` boundary. */
export class FixturePolicyReader implements PolicyReader {
  private readonly policies = new Map<string, SettlementPolicy>();

  constructor(policies: readonly SettlementPolicy[] = [DEFAULT_POLICY]) {
    for (const policy of policies) {
      this.policies.set(policyKey(policy.policyId, policy.version), policy);
    }
  }

  get(policyId: string, version: number): SettlementPolicy | undefined {
    return this.policies.get(policyKey(policyId, version));
  }
}

export function policyKey(policyId: string, version: number): string {
  return `${policyId}@${version}`;
}
