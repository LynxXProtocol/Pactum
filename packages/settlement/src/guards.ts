/**
 * Pact/policy guards shared by the delivery and escalation paths.
 *
 * All of these fail closed. A guard never "repairs" state: if the pact is not in
 * a state this package is allowed to act on, the call is rejected with a stable
 * error code and the caller decides what to do next.
 */
import { fail } from './errors.js';
import { assetKey, type PactSnapshot, type PolicyReader, type SettlementPolicy } from './types.js';

/**
 * Resolves the exact policy version a pact accepted.
 *
 * Version pinning matters: bumping a policy's grace window or revision limit
 * must not retroactively change the terms of an in-flight pact.
 */
export function resolveAcceptedPolicy(
  pact: PactSnapshot,
  policies: PolicyReader,
): SettlementPolicy {
  const policy = policies.get(pact.acceptedPolicyId, pact.acceptedPolicyVersion);
  if (!policy) {
    fail(
      'POLICY_NOT_FOUND',
      `Accepted policy ${pact.acceptedPolicyId}@${pact.acceptedPolicyVersion} is not available for pact ${pact.pactId}.`,
      {
        pactId: pact.pactId,
        policyId: pact.acceptedPolicyId,
        policyVersion: pact.acceptedPolicyVersion,
      },
    );
  }
  if (policy.version !== pact.acceptedPolicyVersion) {
    fail(
      'POLICY_MISMATCH',
      `Policy ${policy.policyId} resolved at version ${policy.version}, but pact ${pact.pactId} accepted version ${pact.acceptedPolicyVersion}.`,
      {
        pactId: pact.pactId,
        expectedPolicyVersion: pact.acceptedPolicyVersion,
        resolvedPolicyVersion: policy.version,
      },
    );
  }
  return policy;
}

/**
 * Requires a paid, still-open pact.
 *
 * `delivery_before_funding` and `delivery_after_settlement` are the two
 * rejections issue #409 asks for; they are split into distinct codes so the API
 * can return 409 with a precise reason instead of a generic failure.
 */
export function assertFundedAndOpen(pact: PactSnapshot): void {
  switch (pact.fundingState) {
    case 'funded':
      break;
    case 'draft':
    case 'awaiting_funding':
    case 'funding_pending':
      fail(
        'PACT_NOT_FUNDED',
        `Pact ${pact.pactId} is not funded (state: ${pact.fundingState}); delivery cannot be recorded before funding.`,
        { pactId: pact.pactId, fundingState: pact.fundingState },
      );
      break;
    case 'released':
    case 'refunded':
    case 'cancelled':
      fail(
        'PACT_ALREADY_SETTLED',
        `Pact ${pact.pactId} is already settled (state: ${pact.fundingState}); delivery cannot be recorded after settlement.`,
        { pactId: pact.pactId, fundingState: pact.fundingState },
      );
      break;
  }

  if (pact.lifecycle === 'frozen') {
    fail(
      'PACT_FROZEN',
      `Pact ${pact.pactId} is frozen while a dispute is open; delivery is blocked until it is resolved.`,
      { pactId: pact.pactId, lifecycle: pact.lifecycle },
    );
  }
  if (pact.lifecycle === 'closed') {
    fail('PACT_ALREADY_SETTLED', `Pact ${pact.pactId} is closed.`, {
      pactId: pact.pactId,
      lifecycle: pact.lifecycle,
    });
  }
}

/** Requires the pact's network to be one the accepted policy supports. */
export function assertSupportedNetwork(pact: PactSnapshot, policy: SettlementPolicy): void {
  if (!policy.supportedNetworks.includes(pact.network)) {
    fail(
      'UNSUPPORTED_NETWORK',
      `Pact ${pact.pactId} is on network ${pact.network}, which policy ${policy.policyId}@${policy.version} does not support.`,
      { pactId: pact.pactId, network: pact.network, policyId: policy.policyId },
    );
  }
}

/** Requires the pact's asset to be allow-listed by the accepted policy. */
export function assertSupportedAsset(pact: PactSnapshot, policy: SettlementPolicy): void {
  let key: string;
  try {
    key = assetKey(pact.asset);
  } catch {
    fail('UNSUPPORTED_ASSET', `Pact ${pact.pactId} has an invalid asset reference.`, {
      pactId: pact.pactId,
    });
  }
  if (!policy.supportedAssets.includes(key)) {
    fail(
      'UNSUPPORTED_ASSET',
      `Asset ${key} on pact ${pact.pactId} is not supported by policy ${policy.policyId}@${policy.version}.`,
      { pactId: pact.pactId, asset: key, policyId: policy.policyId },
    );
  }
}
