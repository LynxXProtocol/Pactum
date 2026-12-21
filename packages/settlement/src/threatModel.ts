/**
 * Funds and authority threat model & runtime boundary guard (PACT-004 / issue #476).
 *
 * Models owner/admin/timelock/guardian/resolver/provider/relayer/sponsor/party
 * powers, maps fund-loss and stuck-fund scenarios to enforceable mitigations, and
 * provides `AuthorityBoundaryGuard` + `assessThreatRecovery`.
 */
import { fail } from './errors.js';
import {
  assertNoSecretMaterial,
  expectedNetworkPassphrase,
  isValidContractAddress,
  isValidEscrowAddress,
} from './strkey.js';
import type { Network } from './types.js';

export const THREAT_MODEL_VERSION = 'pact-004.v1' as const;

export type AuthorityRole =
  | 'admin'
  | 'timelock_admin'
  | 'timelock_guardian'
  | 'pause_guardian'
  | 'resolver'
  | 'provider'
  | 'relayer'
  | 'sponsor'
  | 'buyer'
  | 'seller';

export type ThreatScenarioCategory = 'fund_loss' | 'stuck_fund' | 'authority_escalation';

export interface AuthorityRoleSpec {
  readonly role: AuthorityRole;
  readonly trustLayer: 'governance' | 'infrastructure' | 'external_custody' | 'pact_party';
  readonly allowedActions: readonly string[];
  readonly forbiddenActions: readonly string[];
  readonly canMoveEscrowedFunds: boolean;
  readonly canAlterAcceptedTerms: boolean;
  readonly compromiseBlastRadius: string;
  readonly compromiseContainment: string;
  readonly sourceReferences: readonly string[];
}

export const AUTHORITY_MATRIX: Readonly<Record<AuthorityRole, AuthorityRoleSpec>> = Object.freeze({
  admin: Object.freeze({
    role: 'admin',
    trustLayer: 'governance',
    allowedActions: Object.freeze([
      'pause_global',
      'unpause_global',
      'pause_exit',
      'unpause_exit',
      'set_pause_guardian',
      'register_provider',
      'revoke_provider',
      'init_upgrade_admin',
    ]),
    forbiddenActions: Object.freeze([
      'direct_upgrade',
      'redirect_escrow_funds',
      'authorize_release',
      'refund_funds',
      'alter_accepted_terms',
      'resolve_dispute',
    ]),
    canMoveEscrowedFunds: false,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Can halt protocol intake/exit or register/revoke bridge providers; cannot move escrowed funds or bypass 7-day Timelock upgrades once UpgradeAdmin is installed.',
    compromiseContainment:
      'Rotate admin via multisig/governance, revoke malicious provider registrations in PactBridge, and unpause exits.',
    sourceReferences: Object.freeze([
      'contracts/registry/src/lib.rs',
      'contracts/registry/src/pausable.rs',
      'contracts/pact_bridge/src/lib.rs',
    ]),
  }),
  timelock_admin: Object.freeze({
    role: 'timelock_admin',
    trustLayer: 'governance',
    allowedActions: Object.freeze(['queue_upgrade', 'execute_upgrade', 'cancel_upgrade']),
    forbiddenActions: Object.freeze([
      'bypass_min_delay',
      'redirect_escrow_funds',
      'authorize_release',
      'alter_accepted_terms',
    ]),
    canMoveEscrowedFunds: false,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Can queue a candidate Wasm upgrade hash, but execution is blocked for MIN_DELAY_SECONDS (7 days) and observable on-chain.',
    compromiseContainment:
      'Timelock guardian cancels queued proposal and co-signs admin rotation (bumping AdminEpoch to invalidate stale proposals).',
    sourceReferences: Object.freeze([
      'contracts/timelock/src/lib.rs',
      'contracts/registry/src/upgrade.rs',
    ]),
  }),
  timelock_guardian: Object.freeze({
    role: 'timelock_guardian',
    trustLayer: 'governance',
    allowedActions: Object.freeze(['cancel_upgrade', 'cosign_admin_rotation']),
    forbiddenActions: Object.freeze([
      'queue_upgrade',
      'execute_upgrade',
      'redirect_escrow_funds',
      'alter_accepted_terms',
      'pause_exit',
    ]),
    canMoveEscrowedFunds: false,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius: 'Can veto/cancel queued upgrades (liveness griefing), never queue/execute or touch funds.',
    compromiseContainment: 'Timelock admin rotates guardian key via governance co-signature.',
    sourceReferences: Object.freeze(['contracts/timelock/src/lib.rs']),
  }),
  pause_guardian: Object.freeze({
    role: 'pause_guardian',
    trustLayer: 'governance',
    allowedActions: Object.freeze(['pause_intake', 'unpause_intake']),
    forbiddenActions: Object.freeze([
      'pause_exit',
      'pause_global',
      'upgrade_contract',
      'redirect_escrow_funds',
      'alter_accepted_terms',
      'resolve_dispute',
    ]),
    canMoveEscrowedFunds: false,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Can pause new commitment intake only; existing disputes, refunds, and settlement exits remain open.',
    compromiseContainment: 'Admin calls set_pause_guardian(None) and unpause_intake.',
    sourceReferences: Object.freeze(['contracts/registry/src/pausable.rs']),
  }),
  resolver: Object.freeze({
    role: 'resolver',
    trustLayer: 'pact_party',
    allowedActions: Object.freeze(['open_dispute', 'resolve_dispute', 'allocate_resolution']),
    forbiddenActions: Object.freeze([
      'edit_terms',
      'approve_delivery',
      'authorize_release',
      'divert_to_outsider',
      'resolve_without_freeze',
    ]),
    canMoveEscrowedFunds: true,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Can allocate frozen disputed escrow between accepted buyer, accepted seller, and configured fixed fee recipient only.',
    compromiseContainment:
      'ScopedSigningService isolates resolver key from sponsor; rotate resolver key immediately with zero overlap and reject allocations violating conservation or recipient binding.',
    sourceReferences: Object.freeze([
      'packages/settlement/src/resolution.ts',
      'packages/settlement/src/dispute.ts',
      'backend/src/kms/scopedSigning.ts',
    ]),
  }),
  provider: Object.freeze({
    role: 'provider',
    trustLayer: 'external_custody',
    allowedActions: Object.freeze([
      'deploy_escrow',
      'prepare_release',
      'submit_signed_tx',
      'read_escrow_state',
    ]),
    forbiddenActions: Object.freeze([
      'alter_accepted_terms',
      'forge_buyer_approval',
      'mutate_escrow_post_acceptance',
      'divert_payout_address',
      'bypass_code_hash_pin',
    ]),
    canMoveEscrowedFunds: true,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Custodial escrow implementation could halt, return contradictory state, or attempt tampered unsigned XDR; raw Trustless Work exposes update-escrow.',
    compromiseContainment:
      'Pin immutable provider code_hash in PactBridge, verify unsigned XDR before signing (verifyPreparedEscrowEnvelope), revoke compromised providers, and reconcile via canonical reads.',
    sourceReferences: Object.freeze([
      'contracts/pact_bridge/src/lib.rs',
      'packages/settlement/src/provider.ts',
      'packages/settlement/src/compatibility.ts',
    ]),
  }),
  relayer: Object.freeze({
    role: 'relayer',
    trustLayer: 'infrastructure',
    allowedActions: Object.freeze([
      'generate_state_proof',
      'relay_signed_tx',
      'index_events',
      'bump_ttl',
    ]),
    forbiddenActions: Object.freeze([
      'authorize_release',
      'refund_funds',
      'approve_delivery',
      'resolve_dispute',
      'alter_accepted_terms',
      'forge_state_proof',
    ]),
    canMoveEscrowedFunds: false,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Can drop/delay proof updates or exhaust gas sponsorship budget; cannot forge signed buyer/resolver transactions or bypass on-chain Merkle/Soroban verification.',
    compromiseContainment:
      'Quarantine compromised relayer, verify state proofs client-side via stateProofVerifier, and replay durable outbox jobs.',
    sourceReferences: Object.freeze([
      'backend/src/relayer/relayerService.ts',
      'backend/src/relayer/verifier.ts',
      'sdk/js/src/verifier/stateProofVerifier.ts',
    ]),
  }),
  sponsor: Object.freeze({
    role: 'sponsor',
    trustLayer: 'infrastructure',
    allowedActions: Object.freeze(['sponsor_network_fee', 'bump_ttl']),
    forbiddenActions: Object.freeze([
      'resolve_dispute',
      'authorize_release',
      'refund_funds',
      'draw_from_escrow_principal',
      'alter_accepted_terms',
    ]),
    canMoveEscrowedFunds: false,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Bounded to configured daily/monthly sponsorship gas stroops cap (SponsorshipBudget); cannot mint dispute resolutions or touch escrowed principal.',
    compromiseContainment:
      'Rotate sponsor key in ScopedSigningService with 0-overlap and disable/cap SPONSORSHIP_BUDGET_ENFORCED; users self-pay network fees.',
    sourceReferences: Object.freeze([
      'backend/src/kms/scopedSigning.ts',
      'backend/src/sponsorship/sponsorshipBudget.ts',
    ]),
  }),
  buyer: Object.freeze({
    role: 'buyer',
    trustLayer: 'pact_party',
    allowedActions: Object.freeze([
      'accept_terms',
      'fund_escrow',
      'approve_delivery',
      'authorize_release',
      'execute_release',
      'open_dispute',
      'open_deadline_escalation',
      'withdraw_deadline_escalation',
      'consent_cancel',
    ]),
    forbiddenActions: Object.freeze([
      'edit_terms',
      'submit_delivery',
      'resolve_dispute',
      'change_parties_after_acceptance',
      'unilateral_refund_without_consent_or_resolution',
    ]),
    canMoveEscrowedFunds: true,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Attacker with buyer signing key can fund, prematurely approve/release escrowed funds to accepted seller, or open a dispute.',
    compromiseContainment:
      'Freeze/revoke session in auth store, rotate buyer wallet/passkey, and inspect canonical escrow state before any release submission.',
    sourceReferences: Object.freeze([
      'packages/domain/src/payment-rules.ts',
      'packages/settlement/src/release.ts',
      'packages/settlement/src/funding.ts',
    ]),
  }),
  seller: Object.freeze({
    role: 'seller',
    trustLayer: 'pact_party',
    allowedActions: Object.freeze([
      'edit_terms_draft',
      'submit_delivery',
      'open_dispute',
      'consent_cancel',
    ]),
    forbiddenActions: Object.freeze([
      'accept_terms',
      'approve_delivery',
      'authorize_release',
      'resolve_dispute',
      'change_parties_after_acceptance',
      'redirect_payout_after_acceptance',
    ]),
    canMoveEscrowedFunds: false,
    canAlterAcceptedTerms: false,
    compromiseBlastRadius:
      'Attacker with seller key can submit new delivery revisions (which invalidate prior buyer approval to approval_stale) or consent to cancel.',
    compromiseContainment:
      'Buyer approval binds to exact revision + contentDigest (ReleaseAuthorizer); compromised seller cannot self-approve or release.',
    sourceReferences: Object.freeze([
      'packages/domain/src/payment-rules.ts',
      'packages/settlement/src/delivery.ts',
      'packages/settlement/src/release.ts',
    ]),
  }),
});

export interface FundThreatScenario {
  readonly id: string;
  readonly title: string;
  readonly category: ThreatScenarioCategory;
  readonly threatActor: AuthorityRole | 'outsider';
  readonly attackVector: string;
  readonly mitigationModule: string;
  readonly enforcedInvariant: string;
  readonly errorCode: string;
  readonly recoveryProcedure: string;
  readonly residualRisk: string;
}

export const FUND_THREAT_SCENARIOS: readonly FundThreatScenario[] = Object.freeze([
  Object.freeze({
    id: 'THREAT-01-REENTRANCY-CHECK-AUTH',
    title: 'Reentrancy via C-account __check_auth callback during require_auth',
    category: 'fund_loss',
    threatActor: 'outsider',
    attackVector:
      'A malicious C-account contract re-enters state-mutating Registry or PactBridge entrypoints mid-execution during require_auth.',
    mitigationModule: 'contracts/registry/src/reentrancy.rs & contracts/pact_bridge/src/lib.rs',
    enforcedInvariant:
      'Every state-mutating entrypoint calls enter_reentrancy before require_auth and exit_reentrancy only after storage commits.',
    errorCode: 'ReentrantCall',
    recoveryProcedure: 'Transaction reverts atomically; no partial state or funds move.',
    residualRisk: 'Low: external escrow providers must also implement Soroban reentrancy guards.',
  }),
  Object.freeze({
    id: 'THREAT-02-UNILATERAL-UPGRADE',
    title: 'Admin key compromise attempting instant malicious Wasm upgrade',
    category: 'authority_escalation',
    threatActor: 'admin',
    attackVector:
      'Compromised admin key attempts immediate executable replacement to drain escrow or rewrite commitment state.',
    mitigationModule: 'contracts/timelock/src/lib.rs & contracts/registry/src/upgrade.rs',
    enforcedInvariant:
      'UpgradeAdmin is TimelockContract with fixed MIN_DELAY_SECONDS (7 days) and AdminEpoch rotation invalidation.',
    errorCode: 'UpgradeAdminNotSet / DelayTooShort',
    recoveryProcedure:
      'Timelock guardian calls cancel on the queued proposal and co-signs admin rotation before 7-day delay expires.',
    residualRisk: 'Social/governance collusion between timelock_admin and timelock_guardian over 7 days.',
  }),
  Object.freeze({
    id: 'THREAT-03-MUTABLE-PROVIDER-SWAP',
    title: 'Mutable escrow provider bait-and-switch or post-acceptance update',
    category: 'fund_loss',
    threatActor: 'provider',
    attackVector:
      'External provider swaps contract implementation or invokes update-escrow to alter payout receiver/amount after buyer funds.',
    mitigationModule: 'contracts/pact_bridge/src/lib.rs & packages/settlement/src/compatibility.ts',
    enforcedInvariant:
      'PactBridge.register_provider rejects immutable == false and pins code_hash; verifyPreparedEscrowEnvelope checks contract, amount, and recipient before signing.',
    errorCode: 'MutableImplementation / CONTRACT_MISMATCH',
    recoveryProcedure:
      'Call PactBridge.revoke_provider and mark UpgradeKey::ProviderQuarantined; existing pacts exit via verified snapshot.',
    residualRisk: 'Raw Trustless Work API exposes update-escrow; must stay behind PactBridge + envelope check.',
  }),
  Object.freeze({
    id: 'THREAT-04-CONFUSED-DEPUTY-SIGNER',
    title: 'Sponsor/relayer confused-deputy escalation or cross-account action',
    category: 'authority_escalation',
    threatActor: 'sponsor',
    attackVector:
      'Compromised sponsor or relayer credential attempts dispute resolution, release authorization, or cross-account mutation.',
    mitigationModule: 'backend/src/kms/scopedSigning.ts & packages/settlement/src/threatModel.ts',
    enforcedInvariant:
      'ScopedSigningService isolates sponsor vs resolver key lineages; AuthorityBoundaryGuard binds principal.accountId === resourceAccountId and action scope.',
    errorCode: 'SIGNING_FORBIDDEN / SIGNER_AUTHORITY_INVALID',
    recoveryProcedure:
      'Rotate compromised role key with zero overlap and reject all tokens from retired keyVersion.',
    residualRisk: 'Short-lived (5m default) tokens remain valid until TTL expiry unless explicitly retired.',
  }),
  Object.freeze({
    id: 'THREAT-05-EXIT-PAUSE-GRIEFING',
    title: 'Operational pause guardian freezing participant exits/refunds',
    category: 'stuck_fund',
    threatActor: 'pause_guardian',
    attackVector:
      'Compromised pause_guardian attempts to invoke pause_exit or global pause to trap funded escrows.',
    mitigationModule: 'contracts/registry/src/pausable.rs',
    enforcedInvariant:
      'PauseGuardian is strictly scoped to PauseKey::IntakePaused; exit paths (resolve_dispute, refunds, exits) remain open.',
    errorCode: 'NotAdmin',
    recoveryProcedure: 'Admin revokes pause_guardian via set_pause_guardian(None) and unpauses intake.',
    residualRisk: 'Compromised full Admin key can still pause_exit until rotated.',
  }),
  Object.freeze({
    id: 'THREAT-06-RESOLVER-ABSENT-STUCK-DISPUTE',
    title: 'Dispute opened without a distinct configured resolver',
    category: 'stuck_fund',
    threatActor: 'buyer',
    attackVector:
      'A party freezes a funded pact into disputed state when no independent resolver exists, permanently locking escrow.',
    mitigationModule: 'packages/domain/src/payment-rules.ts & packages/settlement/src/dispute.ts',
    enforcedInvariant:
      'evaluatePactAction(open_dispute) and DisputeFreezeCoordinator reject dispute opening unless a distinct non-party resolver is configured.',
    errorCode: 'RESOLVER_NOT_CONFIGURED / PROVIDER_ROLE_MISMATCH',
    recoveryProcedure:
      'Blocked upfront before escrow freezes; parties use ordinary delivery release or mutual cancellation.',
    residualRisk: 'If configured external resolver permanently loses keys, governance/policy fallback is needed.',
  }),
  Object.freeze({
    id: 'THREAT-07-POST-ACCEPTANCE-PARTY-SWAP',
    title: 'Post-acceptance seller/buyer/escrow mutation to divert payout',
    category: 'fund_loss',
    threatActor: 'seller',
    attackVector:
      'Party or backend bug mutates buyer, seller, resolver, or escrowAddress after acceptance to redirect funds.',
    mitigationModule: 'packages/domain/src/payment-rules.ts & packages/settlement/src/threatModel.ts',
    enforcedInvariant:
      'Accepted fields (buyer, seller, resolver, termsDigest, amount, asset, network, dueAt, escrowAddress) are immutable after acceptance.',
    errorCode: 'PACT_FROZEN / TERMS_MISMATCH',
    recoveryProcedure:
      'Reject mutation fail-closed; execute only against canonical accepted snapshot.',
    residualRisk: 'None once verified before signing.',
  }),
  Object.freeze({
    id: 'THREAT-08-PROVIDER-OUTAGE-DOUBLE-PAY',
    title: 'Ambiguous timeout or provider outage causing duplicate fund/release',
    category: 'fund_loss',
    threatActor: 'provider',
    attackVector:
      'Network/provider times out after ledger commit; naive retry submits a second deposit or double release.',
    mitigationModule: 'packages/settlement/src/execution.ts & packages/settlement/src/provider.ts',
    enforcedInvariant:
      'Idempotent reservation persists across ambiguous failures; retries inspect canonical ledger via reconcileAfterOutage before resubmission.',
    errorCode: 'PROVIDER_OUTAGE / ATTEMPT_IN_FLIGHT',
    recoveryProcedure:
      'Run reconcileAfterOutage; recover landed receipt without second tx or fail closed on CONTRADICTORY_PROVIDER_STATE.',
    residualRisk: 'Requires durable receipt/attempt storage in production.',
  }),
  Object.freeze({
    id: 'THREAT-09-TOKEN-RESTRICTION-STUCK-PAYOUT',
    title: 'Missing destination trustline or issuer auth revocation trapping payout',
    category: 'stuck_fund',
    threatActor: 'outsider',
    attackVector:
      'Seller lacks USDC trustline or issuer revokes authorization; settlement marks paid despite failed transfer or drains gas in loops.',
    mitigationModule: 'packages/settlement/src/tokenRestrictions.ts & packages/settlement/src/execution.ts',
    enforcedInvariant:
      'Never mark paid without confirmed transfer proof; TokenRestrictionGuard preserves escrow principal and blocks retries until revalidation passes.',
    errorCode: 'TRUSTLINE_MISSING / REVALIDATION_REQUIRED',
    recoveryProcedure:
      'Recipient restores trustline/issuer authorization; run revalidateSettlement before retrying release.',
    residualRisk: 'Issuer freeze/clawback on regulated assets remains an issuer-level risk.',
  }),
  Object.freeze({
    id: 'THREAT-10-CANCEL-VS-RELEASE-RACE',
    title: 'Concurrent mutual cancellation racing with approved buyer release',
    category: 'fund_loss',
    threatActor: 'buyer',
    attackVector:
      'Buyer approves release and concurrently triggers mutual cancellation to double-spend or confuse settlement state.',
    mitigationModule: 'packages/settlement/src/cancellation.ts & packages/settlement/src/threatModel.ts',
    enforcedInvariant:
      'MutualCancellationCoordinator blocks cancel once release is authorized/in-flight; AuthorityBoundaryGuard serializes concurrent pact mutations.',
    errorCode: 'SETTLEMENT_ALREADY_APPROVED / ATTEMPT_IN_FLIGHT',
    recoveryProcedure:
      'Let in-flight canonical transaction settle and reconcile via ledger before allowing any state transition.',
    residualRisk: 'Requires atomic DB lock / unique constraint in production store.',
  }),
  Object.freeze({
    id: 'THREAT-11-SILENCE-APPROVAL-CONFUSION',
    title: 'Buyer silence after delivery due time treated as implicit release approval',
    category: 'fund_loss',
    threatActor: 'seller',
    attackVector:
      'System auto-releases funds to seller on deadline expiry without explicit buyer approval.',
    mitigationModule: 'packages/settlement/src/escalation.ts & docs/payment-pacts/lifecycle-and-money-rules.md',
    enforcedInvariant:
      'Silence never proves delivery (deliveryProven: false); expiry unlocks only the accepted policy remedy (refund/dispute/cancel).',
    errorCode: 'SILENCE_NOT_DELIVERY_PROOF / APPROVAL_REQUIRED',
    recoveryProcedure:
      'Buyer or policy remedy initiates explicit escalation; no automatic fund transfer occurs.',
    residualRisk: 'None under pact-002.v1.',
  }),
]);

export interface AuthorityPrincipal {
  readonly subject: string;
  readonly accountId: string;
  readonly role: AuthorityRole;
  readonly scopes: readonly string[];
  readonly issuedAtSec: number;
  readonly expiresAtSec: number;
  readonly jti: string;
  readonly keyVersion: number;
}

export interface CanonicalAcceptedPactBinding {
  readonly pactId: string;
  readonly accepted: boolean;
  readonly buyer: string;
  readonly seller: string;
  readonly resolver?: string | null;
  readonly escrowAddress: string;
  readonly termsDigest: string;
  readonly networkPassphrase: string;
}

export interface AuthorityEvaluationInput {
  readonly pactId: string;
  readonly action: string;
  readonly actorRole: AuthorityRole;
  readonly network: Network;
  readonly networkPassphrase: string;
  readonly escrowAddress: string;
  readonly resourceAccountId: string;
  readonly acceptedTermsDigest: string;
  readonly nowSec: number;
  readonly minActiveKeyVersion?: number;
  readonly principal: AuthorityPrincipal;
  readonly canonicalPact: CanonicalAcceptedPactBinding;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Fail-closed runtime authority boundary enforcing AuthN/AuthZ separation,
 * least privilege, replay protection, credential freshness, post-acceptance
 * immutability, concurrency serialization, and secret redaction.
 */
export class AuthorityBoundaryGuard {
  private readonly seenJtis = new Set<string>();
  private readonly inFlightLocks = new Set<string>();

  async authorizeAndReserve<T>(
    input: AuthorityEvaluationInput,
    fn: () => Promise<T>,
  ): Promise<T> {
    assertNoSecretMaterial(input, 'authority-boundary');

    const { principal, canonicalPact } = input;
    if (
      !input.pactId?.trim() ||
      !principal ||
      !principal.subject?.trim() ||
      !principal.jti?.trim() ||
      !isValidEscrowAddress(principal.accountId) ||
      !isValidEscrowAddress(input.resourceAccountId)
    ) {
      fail('INVALID_REQUEST', 'Malformed principal or pact authority request.', {
        pactId: input.pactId ?? null,
      });
    }

    if (!isValidContractAddress(input.escrowAddress)) {
      fail('CONTRACT_MISMATCH', 'Invalid escrow contract address.', { pactId: input.pactId });
    }

    // 1. AuthN freshness & key-version check
    if (principal.expiresAtSec <= input.nowSec || principal.issuedAtSec > input.nowSec + 60) {
      fail('AUTHORIZATION_EXPIRED', 'Credential is expired or has an invalid issuance window.', {
        pactId: input.pactId,
      });
    }
    if (
      input.minActiveKeyVersion !== undefined &&
      principal.keyVersion < input.minActiveKeyVersion
    ) {
      fail('AUTHORIZATION_EXPIRED', 'Credential signed by a retired key version.', {
        pactId: input.pactId,
        keyVersion: principal.keyVersion,
      });
    }

    // 2. AuthZ least-privilege matrix & scope check
    const roleSpec = AUTHORITY_MATRIX[input.actorRole];
    if (
      !roleSpec ||
      principal.role !== input.actorRole ||
      roleSpec.forbiddenActions.includes(input.action) ||
      !roleSpec.allowedActions.includes(input.action) ||
      !principal.scopes.includes(input.action)
    ) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        `Role "${input.actorRole}" is not authorized for action "${input.action}".`,
        { pactId: input.pactId, role: input.actorRole, action: input.action },
      );
    }

    // 3. Confused-deputy canonical resource binding
    if (principal.accountId !== input.resourceAccountId) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        'Principal accountId is not bound to the canonical resourceAccountId.',
        { pactId: input.pactId, role: input.actorRole },
      );
    }

    // 4. Canonical pact/network/terms/escrow & post-acceptance party immutability
    const expectedPassphrase = expectedNetworkPassphrase(input.network, canonicalPact.networkPassphrase);
    if (
      input.networkPassphrase !== expectedPassphrase ||
      input.networkPassphrase !== canonicalPact.networkPassphrase
    ) {
      fail('NETWORK_MISMATCH', 'Network passphrase does not match canonical pact network.', {
        pactId: input.pactId,
      });
    }

    if (input.escrowAddress !== canonicalPact.escrowAddress) {
      fail('CONTRACT_MISMATCH', 'Escrow address does not match canonical accepted binding.', {
        pactId: input.pactId,
      });
    }

    if (input.acceptedTermsDigest !== canonicalPact.termsDigest) {
      fail('TERMS_MISMATCH', 'Terms digest does not match canonical accepted pact terms.', {
        pactId: input.pactId,
      });
    }

    if (
      canonicalPact.resolver &&
      (canonicalPact.resolver === canonicalPact.buyer ||
        canonicalPact.resolver === canonicalPact.seller)
    ) {
      fail('PROVIDER_ROLE_MISMATCH', 'Resolver cannot collide with buyer or seller.', {
        pactId: input.pactId,
      });
    }

    if (canonicalPact.accepted) {
      if (input.actorRole === 'buyer' && input.resourceAccountId !== canonicalPact.buyer) {
        fail('PACT_FROZEN', 'Buyer account cannot be changed after pact acceptance.', {
          pactId: input.pactId,
        });
      }
      if (input.actorRole === 'seller' && input.resourceAccountId !== canonicalPact.seller) {
        fail('PACT_FROZEN', 'Seller account cannot be changed after pact acceptance.', {
          pactId: input.pactId,
        });
      }
      if (
        input.actorRole === 'resolver' &&
        (!canonicalPact.resolver || input.resourceAccountId !== canonicalPact.resolver)
      ) {
        fail('PACT_FROZEN', 'Resolver account cannot be changed after pact acceptance.', {
          pactId: input.pactId,
        });
      }
    }

    // 5. Single-use jti replay prevention
    if (this.seenJtis.has(principal.jti)) {
      fail('REPLAY_DETECTED', 'Credential jti replay rejected.', {
        pactId: input.pactId,
      });
    }
    this.seenJtis.add(principal.jti);

    // 6. Concurrency serialization per (pactId, action)
    const lockKey = `${input.pactId}:${input.action}`;
    if (this.inFlightLocks.has(lockKey)) {
      fail('ATTEMPT_IN_FLIGHT', `Concurrent "${input.action}" already in flight for pact.`, {
        pactId: input.pactId,
        action: input.action,
      });
    }

    this.inFlightLocks.add(lockKey);
    try {
      return await fn();
    } finally {
      this.inFlightLocks.delete(lockKey);
    }
  }
}

export type ThreatIncidentInput =
  | { readonly kind: 'key_compromise'; readonly compromisedRole: AuthorityRole; readonly pactId: string }
  | { readonly kind: 'provider_outage'; readonly pactId: string }
  | { readonly kind: 'stuck_dispute_no_resolver'; readonly pactId: string }
  | { readonly kind: 'token_restriction'; readonly pactId: string }
  | { readonly kind: 'malicious_upgrade_queued'; readonly pactId: string }
  | { readonly kind: 'exit_pause_emergency'; readonly pactId: string };

export interface ThreatRecoveryPlan {
  readonly kind: ThreatIncidentInput['kind'];
  readonly pactId: string;
  readonly immediateContainment: string;
  readonly preservesEscrowPrincipal: true;
  readonly steps: readonly string[];
}

/**
 * Maps an authority or stuck-fund incident to a deterministic, non-destructive
 * recovery procedure without clearing audit trails or bypassing governance delays.
 */
export function assessThreatRecovery(incident: ThreatIncidentInput): ThreatRecoveryPlan {
  switch (incident.kind) {
    case 'key_compromise': {
      const spec = AUTHORITY_MATRIX[incident.compromisedRole];
      return Object.freeze({
        kind: incident.kind,
        pactId: incident.pactId,
        immediateContainment: `Immediately rotate ${incident.compromisedRole} signing credentials with zero overlap.`,
        preservesEscrowPrincipal: true,
        steps: Object.freeze([
          spec.compromiseContainment,
          'Bump minActiveKeyVersion so all pre-rotation tokens fail closed with AUTHORIZATION_EXPIRED.',
          'Audit recent actions via correlationId without deleting persisted receipts or intents.',
        ]),
      });
    }
    case 'provider_outage':
      return Object.freeze({
        kind: incident.kind,
        pactId: incident.pactId,
        immediateContainment: 'Keep existing idempotency reservation locked; block blind resubmission.',
        preservesEscrowPrincipal: true,
        steps: Object.freeze([
          'Call EscrowProviderBoundary.reconcileAfterOutage against canonical Soroban RPC state.',
          'If canonical state shows funded/released/refunded with exact balance conservation, recover receipt.',
          'If canonical balance contradicts status, quarantine pact (CONTRADICTORY_PROVIDER_STATE) for manual inspection.',
        ]),
      });
    case 'stuck_dispute_no_resolver':
      return Object.freeze({
        kind: incident.kind,
        pactId: incident.pactId,
        immediateContainment: 'Prevent dispute freeze upfront (RESOLVER_NOT_CONFIGURED).',
        preservesEscrowPrincipal: true,
        steps: Object.freeze([
          'Verify PactSnapshot resolver configuration before invoking provider dispute.',
          'Route uncontested completion via ReleaseAuthorizer or unanimous MutualCancellationCoordinator.',
        ]),
      });
    case 'token_restriction':
      return Object.freeze({
        kind: incident.kind,
        pactId: incident.pactId,
        immediateContainment: 'Keep pact status non-paid and block retry until revalidation passes.',
        preservesEscrowPrincipal: true,
        steps: Object.freeze([
          'Verify escrow balance remains preserved (assertFundsPreserved).',
          'Prompt recipient to establish asset trustline / issuer authorization.',
          'Run revalidateSettlement / TokenRestrictionGuard before retrying payout.',
        ]),
      });
    case 'malicious_upgrade_queued':
      return Object.freeze({
        kind: incident.kind,
        pactId: incident.pactId,
        immediateContainment: 'Veto queued proposal in TimelockContract before MIN_DELAY_SECONDS (7d) elapses.',
        preservesEscrowPrincipal: true,
        steps: Object.freeze([
          'Timelock guardian calls cancel on the queued proposal ID.',
          'Co-sign admin rotation in TimelockContract to bump AdminEpoch and invalidate stale proposals.',
          'Pause intake if needed while keeping participant exits operational.',
        ]),
      });
    case 'exit_pause_emergency':
      return Object.freeze({
        kind: incident.kind,
        pactId: incident.pactId,
        immediateContainment: 'Use PauseGuardian intake pause first so participant exits stay open.',
        preservesEscrowPrincipal: true,
        steps: Object.freeze([
          'Invoke pause_intake for new risk containment without blocking refunds or dispute exits.',
          'Reserve pause_exit strictly for confirmed exploit containment under Admin authority.',
          'Unpause exits once provider code_hash pinning or patch verification completes.',
        ]),
      });
  }
}
