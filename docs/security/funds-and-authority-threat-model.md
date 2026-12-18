# Funds and Authority Threat Model (`PACT-004` / `#476`)

**Version:** `pact-004.v1`  
**Dependencies:** [`pact-002.v1`](../payment-pacts/lifecycle-and-money-rules.md) (`PACT-002`), [`escrow-provider-compatibility.md`](../payment-pacts/escrow-provider-compatibility.md) (`PACT-003`)  
**Enforceable implementation:** [`packages/settlement/src/threatModel.ts`](../../packages/settlement/src/threatModel.ts)  
**Machine-readable fixture:** [`docs/security/fixtures/funds-and-authority-threat-model.json`](./fixtures/funds-and-authority-threat-model.json)

## 1. Trust Boundaries & Authority Principles

Every money-moving or governance operation enforces:
1. **Least privilege & fail closed:** Unlisted actors, unconfigured resolvers, or expired/retired credentials fail closed before signing or state mutation.
2. **AuthN separated from AuthZ:** Credential validity (`subject`, `issuedAtSec`, `expiresAtSec`, `jti`, `keyVersion`) is verified independently from role capability (`AUTHORITY_MATRIX`) and canonical resource binding (`pactId`, `resourceAccountId`, `escrowAddress`, `networkPassphrase`, `acceptedTermsDigest`).
3. **No admin/relayer/sponsor custody:** Governance (`admin`, `timelock_admin`, `timelock_guardian`, `pause_guardian`) and infrastructure (`relayer`, `sponsor`) roles can **never** move escrowed principal, redirect payouts, forge buyer approval, or alter accepted pact terms.
4. **Zero-leakage diagnostics:** Errors carry stable codes and public IDs/digests only — private keys (`S...`), tokens, and private agreement terms never enter logs or error payloads (`assertNoSecretMaterial`).

## 2. Actor Powers & Account Compromise Matrix

| Actor | Trust Layer | Permitted Actions | Explicitly Forbidden Powers | Compromise Blast Radius & Containment | Code References |
| --- | --- | --- | --- | --- | --- |
| `admin` | Governance | `pause_global`, `unpause_global`, `pause_exit`, `unpause_exit`, `set_pause_guardian`, `register_provider`, `revoke_provider`, `init_upgrade_admin` | `direct_upgrade` (post-timelock), `redirect_escrow_funds`, `authorize_release`, `refund_funds`, `alter_accepted_terms`, `resolve_dispute` | Can halt exits/intake or register/revoke bridge providers; cannot move escrowed funds or skip 7d timelock. Rotate multisig, revoke malicious bridge providers, unpause exits. | [`contracts/registry/src/lib.rs`](../../contracts/registry/src/lib.rs), [`pausable.rs`](../../contracts/registry/src/pausable.rs), [`contracts/pact_bridge/src/lib.rs`](../../contracts/pact_bridge/src/lib.rs) |
| `timelock_admin` | Governance | `queue_upgrade`, `execute_upgrade`, `cancel_upgrade` | `bypass_min_delay`, `redirect_escrow_funds`, `authorize_release`, `alter_accepted_terms` | Can queue a Wasm upgrade hash, blocked for `MIN_DELAY_SECONDS` (`7 days`). `timelock_guardian` cancels proposal and co-signs admin rotation (bumping `AdminEpoch`). | [`contracts/timelock/src/lib.rs`](../../contracts/timelock/src/lib.rs), [`upgrade.rs`](../../contracts/registry/src/upgrade.rs) |
| `timelock_guardian` | Governance | `cancel_upgrade`, `cosign_admin_rotation` | `queue_upgrade`, `execute_upgrade`, `redirect_escrow_funds`, `alter_accepted_terms`, `pause_exit` | Can veto upgrades (liveness griefing only); cannot execute upgrades or touch funds. Rotate guardian key via governance co-signature. | [`contracts/timelock/src/lib.rs`](../../contracts/timelock/src/lib.rs) |
| `pause_guardian` | Governance | `pause_intake`, `unpause_intake` | `pause_exit`, `pause_global`, `upgrade_contract`, `redirect_escrow_funds`, `alter_accepted_terms`, `resolve_dispute` | Can halt new commitment intake only; participant exits/disputes/refunds stay open. Admin clears via `set_pause_guardian(None)`. | [`contracts/registry/src/pausable.rs`](../../contracts/registry/src/pausable.rs) |
| `resolver` | Pact Party (Independent) | `open_dispute`, `resolve_dispute`, `allocate_resolution` | `edit_terms`, `approve_delivery`, `authorize_release`, `divert_to_outsider`, `resolve_without_freeze` | Can split frozen disputed escrow strictly between accepted `buyer`, `seller`, and configured `feeRecipient`. Isolated in `ScopedSigningService`; rotate with zero overlap on compromise. | [`resolution.ts`](../../packages/settlement/src/resolution.ts), [`dispute.ts`](../../packages/settlement/src/dispute.ts), [`scopedSigning.ts`](../../backend/src/kms/scopedSigning.ts) |
| `provider` | External Custody | `deploy_escrow`, `prepare_release`, `submit_signed_tx`, `read_escrow_state` | `alter_accepted_terms`, `forge_buyer_approval`, `mutate_escrow_post_acceptance`, `divert_payout_address`, `bypass_code_hash_pin` | Custodial implementation could halt, return contradictory state, or craft tampered XDR. Mitigated by `PactBridge` immutable `code_hash` pinning and `verifyPreparedEscrowEnvelope` pre-signing. | [`contracts/pact_bridge/src/lib.rs`](../../contracts/pact_bridge/src/lib.rs), [`provider.ts`](../../packages/settlement/src/provider.ts), [`compatibility.ts`](../../packages/settlement/src/compatibility.ts) |
| `relayer` | Infrastructure | `generate_state_proof`, `relay_signed_tx`, `index_events`, `bump_ttl` | `authorize_release`, `refund_funds`, `approve_delivery`, `resolve_dispute`, `alter_accepted_terms`, `forge_state_proof` | Can delay proof updates; cannot forge user/resolver signatures or Merkle proofs (`stateProofVerifier`). Quarantine relayer and replay durable outbox. | [`relayerService.ts`](../../backend/src/relayer/relayerService.ts), [`stateProofVerifier.ts`](../../sdk/js/src/verifier/stateProofVerifier.ts) |
| `sponsor` | Infrastructure | `sponsor_network_fee`, `bump_ttl` | `resolve_dispute`, `authorize_release`, `refund_funds`, `draw_from_escrow_principal`, `alter_accepted_terms` | Bounded to `SponsorshipBudget` daily/monthly stroops cap; never touches escrow principal. Rotate sponsor key in `ScopedSigningService` and fall back to user self-pay. | [`scopedSigning.ts`](../../backend/src/kms/scopedSigning.ts), [`sponsorshipBudget.ts`](../../backend/src/sponsorship/sponsorshipBudget.ts) |
| `buyer` | Pact Party | `accept_terms`, `fund_escrow`, `approve_delivery`, `authorize_release`, `execute_release`, `open_dispute`, `open_deadline_escalation`, `withdraw_deadline_escalation`, `consent_cancel` | `edit_terms`, `submit_delivery`, `resolve_dispute`, `change_parties_after_acceptance`, `unilateral_refund_without_consent_or_resolution` | Compromised buyer key can fund or approve/release to accepted seller. Revoke session, rotate wallet/passkey, and reconcile canonical escrow state. | [`payment-rules.ts`](../../packages/domain/src/payment-rules.ts), [`release.ts`](../../packages/settlement/src/release.ts), [`funding.ts`](../../packages/settlement/src/funding.ts) |
| `seller` | Pact Party | `edit_terms_draft`, `submit_delivery`, `open_dispute`, `consent_cancel` | `accept_terms`, `approve_delivery`, `authorize_release`, `resolve_dispute`, `change_parties_after_acceptance`, `redirect_payout_after_acceptance` | Compromised seller key can submit revisions (turning prior approval `approval_stale`) or consent to cancel; cannot self-approve or release. | [`payment-rules.ts`](../../packages/domain/src/payment-rules.ts), [`delivery.ts`](../../packages/settlement/src/delivery.ts), [`release.ts`](../../packages/settlement/src/release.ts) |

## 3. Fund-Loss & Stuck-Fund Scenario Mapping (`FUND_THREAT_SCENARIOS`)

| ID | Category | Attack / Failure Vector | Enforceable Mitigation | Error Code | Recovery Procedure |
| --- | --- | --- | --- | --- | --- |
| `THREAT-01-REENTRANCY-CHECK-AUTH` | `fund_loss` | C-account `__check_auth` callback re-enters state-mutating contract calls | [`reentrancy.rs`](../../contracts/registry/src/reentrancy.rs) `enter`/`exit` and `PactBridge` `enter_reentrancy` before `require_auth` | `ReentrantCall` | Transaction reverts atomically; no partial mutation persists. |
| `THREAT-02-UNILATERAL-UPGRADE` | `authority_escalation` | Compromised admin attempts instant malicious Wasm upgrade | `TimelockContract` fixed `MIN_DELAY_SECONDS` (7d) + `AdminEpoch` | `UpgradeAdminNotSet` / `DelayTooShort` | Guardian calls `cancel` and co-signs admin rotation. |
| `THREAT-03-MUTABLE-PROVIDER-SWAP` | `fund_loss` | External escrow provider swaps code or calls `update-escrow` post-acceptance | `PactBridge.register_provider` rejects `immutable == false`; `verifyPreparedEscrowEnvelope` validates XDR before signing | `MutableImplementation` / `CONTRACT_MISMATCH` | `PactBridge.revoke_provider` + `UpgradeKey::ProviderQuarantined`. |
| `THREAT-04-CONFUSED-DEPUTY-SIGNER` | `authority_escalation` | Compromised `sponsor` or `relayer` token attempts `resolve_dispute` or cross-account action | `ScopedSigningService` role-key isolation + `AuthorityBoundaryGuard` canonical `accountId` & scope check | `SIGNING_FORBIDDEN` / `SIGNER_AUTHORITY_INVALID` | Rotate compromised role key with 0-overlap; reject retired `keyVersion`. |
| `THREAT-05-EXIT-PAUSE-GRIEFING` | `stuck_fund` | Compromised `pause_guardian` attempts to freeze refunds or exits | `pausable.rs` restricts `PauseGuardian` to `PauseKey::IntakePaused` | `NotAdmin` | Admin calls `set_pause_guardian(None)` and `unpause_intake`. |
| `THREAT-06-RESOLVER-ABSENT-STUCK-DISPUTE` | `stuck_fund` | Dispute opened without a distinct independent resolver | `evaluatePactAction('open_dispute')` & `DisputeFreezeCoordinator` fail closed | `RESOLVER_NOT_CONFIGURED` / `PROVIDER_ROLE_MISMATCH` | Prevented upfront; parties use ordinary release or mutual cancel. |
| `THREAT-07-POST-ACCEPTANCE-PARTY-SWAP` | `fund_loss` | Party/escrow address or `termsDigest` altered after buyer acceptance | `AuthorityBoundaryGuard` & `pact-002.v1` freeze accepted fields | `PACT_FROZEN` / `TERMS_MISMATCH` | Mutation rejected fail-closed; execute only against canonical snapshot. |
| `THREAT-08-PROVIDER-OUTAGE-DOUBLE-PAY` | `fund_loss` | Timeout/outage mid-broadcast triggers duplicate deposit or release | Durable idempotency reservation + `EscrowProviderBoundary.reconcileAfterOutage` | `PROVIDER_OUTAGE` / `ATTEMPT_IN_FLIGHT` | Reconcile canonical ledger first; recover receipt or quarantine `CONTRADICTORY_PROVIDER_STATE`. |
| `THREAT-09-TOKEN-RESTRICTION-STUCK-PAYOUT` | `stuck_fund` | Missing USDC trustline or issuer auth revocation blocks payout | `TokenRestrictionGuard` + `IdempotentSettlementExecutor` keep status non-paid | `TRUSTLINE_MISSING` / `REVALIDATION_REQUIRED` | Restore trustline/auth, run `revalidateSettlement`, then retry. |
| `THREAT-10-CANCEL-VS-RELEASE-RACE` | `fund_loss` | Buyer triggers mutual cancellation concurrently with approved release | `MutualCancellationCoordinator` lock + `AuthorityBoundaryGuard` `(pactId, action)` serialization | `SETTLEMENT_ALREADY_APPROVED` / `ATTEMPT_IN_FLIGHT` | Let canonical in-flight tx settle and reconcile before any next transition. |
| `THREAT-11-SILENCE-APPROVAL-CONFUSION` | `fund_loss` | Buyer silence after deadline treated as delivery approval | `DeadlineEscalation` / `BuyerSilenceEscalation` (`deliveryProven: false`) | `SILENCE_NOT_DELIVERY_PROOF` / `APPROVAL_REQUIRED` | Only explicit agreed remedy (refund/dispute/cancel) unlocks. |

## 4. Supply-Chain & CI Security Gates

- [`.github/workflows/security-audit.yml`](../../.github/workflows/security-audit.yml) runs `npm audit --omit=dev --audit-level=high` (`frontend`, `backend`, `sdk/js`) and `cargo audit` (`contracts/`).
- [`backend/src/security/hardening.ts`](../../backend/src/security/hardening.ts) enforces CSP/CORS/CSRF policies, 40-char commit-SHA action pinning (`auditSupplyChainPinning`), and SHA-256 release provenance checks (`verifyArtifactProvenance`).

## 5. Compatibility Assumptions & Residual Risks

- **PACT-002 / PACT-003 boundary:** `AuthorityBoundaryGuard` consumes canonical accepted pact snapshots without modifying `Registry` `CommitmentStatus` or frozen `v1` HTTP routes. When using Trustless Work (`tw-single-release@1.0+pact-bridge`), `G`-only restriction and Pactum-side `DisputeFreezeCoordinator` are mandatory because Trustless Work blocks `disputeResolver` from calling `dispute-escrow`.
- **Residual risks:**
  - In-memory `AuthorityBoundaryGuard` replay/lock sets and `SponsorshipBudget` counters are single-process safety layers; production deployments must back `jti`/idempotency reservations with durable unique PostgreSQL constraints (e.g., `TransactionIntentStore`).
  - If both `timelock_admin` and `timelock_guardian` collude for 7 days, governance social monitoring must intervene.
  - Regulated asset issuers (e.g., issuer freeze/clawback) sit outside Pactum's custody boundary and require `TokenRestrictionGuard` revalidation.

## 6. Validation Commands

```bash
npm run typecheck --workspace=packages/settlement
npm run build --workspace=packages/settlement
# Focused threat-model & security suite (packages/settlement/tests/threatModel.test.ts)
npm test --workspace=packages/settlement
npm run test:reproducible
```
