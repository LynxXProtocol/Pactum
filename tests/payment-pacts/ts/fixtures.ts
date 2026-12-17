import {
  DepositReconciler,
  DeliveryLedger,
  FixedClock,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
  type SettlementPolicy,
} from '../../../packages/settlement/src/index.js';
import { sha256Hex, toBytes } from '../../../packages/settlement/src/canonical.js';

export const ADVERSARIAL_BUYER = 'GBUSPACRAZBIXDMCLR6QH7JPWRFLYY3IS6ML3SGZGKUM3Y5HJ2WIUSTG';
export const ADVERSARIAL_SELLER = 'GCIJTYRKCNRIP3ZIBLIBWIUS4BF3KP6YNEAO72KQY7TKEFQHCEQG7RKQ';
export const ADVERSARIAL_RESOLVER = 'GBIK5TVK5VT3SR6QPV37RYVQWVP6HDALZXX3NHHR45V7HRTX7XUXJJAI';
export const ADVERSARIAL_OUTSIDER = 'GAVPK5AYGCPM5CESQQUJJCNLUSGW3UZEYAZM4TRX6B6LTNA7CJY6BLGH';
export const BOUND_ESCROW = 'CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT';

export const BASE_TIME = 1_797_360_000;
export const TERMS_DIGEST = sha256Hex(toBytes('pactum-payment-pact-auth-harness-terms'));

export const HARNESS_POLICY: SettlementPolicy = Object.freeze({
  policyId: 'policy.harness.v1',
  version: 1,
  revisionLimit: 2,
  deadlineGraceSeconds: 3_600,
  supportedNetworks: Object.freeze(['testnet'] as const),
  supportedAssets: Object.freeze(['native']),
  remedies: Object.freeze(['refund', 'dispute'] as const),
});

export function makeHarnessPact(overrides: Partial<PactSnapshot> = {}): PactSnapshot {
  return {
    pactId: '18446744073709551610',
    network: 'testnet',
    asset: { code: 'XLM', issuer: null },
    amount: 250_000_000n,
    escrowAddress: BOUND_ESCROW,
    buyer: ADVERSARIAL_BUYER,
    seller: ADVERSARIAL_SELLER,
    termsDigest: TERMS_DIGEST,
    dueAt: BASE_TIME + 86_400,
    fundingState: 'awaiting_funding',
    lifecycle: 'active',
    acceptedPolicyId: HARNESS_POLICY.policyId,
    acceptedPolicyVersion: HARNESS_POLICY.version,
    ...overrides,
  };
}

export function createHarnessContext(pact: PactSnapshot) {
  const pacts: PactReader = { get: (id) => (id === pact.pactId ? pact : null) };
  const policies: PolicyReader = {
    get: (id, version) =>
      id === HARNESS_POLICY.policyId && version === HARNESS_POLICY.version
        ? HARNESS_POLICY
        : null,
  };
  const clock = new FixedClock(BASE_TIME);
  const reconciler = new DepositReconciler({ pacts });
  const delivery = new DeliveryLedger({ pacts, policies, clock });
  return { pacts, policies, clock, reconciler, delivery };
}
