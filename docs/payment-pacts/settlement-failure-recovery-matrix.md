# Settlement Failure and Recovery Matrix (PACT-050 / Issue #369)

**Schema version:** `pact-050.v1`
**API compatibility policy:** `payment-pacts.api.v1`
**Error code source of truth:** [`packages/settlement/src/errors.ts`](../../packages/settlement/src/errors.ts)
**Machine-readable matrix & diagnostic fixtures:** [`fixtures/settlement-failure-recovery-matrix.json`](./fixtures/settlement-failure-recovery-matrix.json)

This matrix maps every supported settlement failure (`SettlementErrorCode`) in `@pactum/settlement` to its **authorized actor**, **intervention tier**, **safe recovery action**, and **expected effect**, and explicitly identifies every case requiring **escrow/RPC provider** or **designated resolver** intervention.

---

## 1. Triage Flow & Safety Invariants

When a user or operator reports a failed settlement transaction:

1. **Collect the safe reference**: Obtain the `supportId` (via [`support-lookup.md`](./support-lookup.md)), `X-Correlation-Id`, and `SettlementError.code` (never ask for or paste Stellar secret seeds `S...`, private keys, or private agreement terms).
2. **Look up the exact `code` below**: Confirm the HTTP status, authorized actor, and whether provider, resolver, or token-issuer intervention is required.
3. **Respect fail-closed invariants**:
   - **Never delete in-flight attempt or funding reservation rows** (`FUNDING_IN_PROGRESS`, `RELEASE_IN_PROGRESS`, `ATTEMPT_IN_FLIGHT`, `TRANSACTION_TIMEOUT`, `PROVIDER_OUTAGE`). Reconcile against canonical Soroban RPC first so a landed transaction is never double-submitted.
   - **Never blind-retry token restrictions** (`TRUSTLINE_MISSING`, `TOKEN_NOT_AUTHORIZED`, `TRANSFER_FAILED`, `ISSUER_REJECTED`, `DESTINATION_INVALID`, `TOKEN_RESTRICTION`). Retries stay blocked (`REVALIDATION_REQUIRED`) until `TokenRestrictionGuard.revalidate` records a fresh `ok` check.
   - **Never unfreeze, bypass, or unilaterally cancel a disputed pact** (`PACT_FROZEN`, `DELIVERY_DISPUTED`, `DISPUTE_ALREADY_OPEN`). Only the designated resolver (or PACT-004 zero-overlap backup resolver) may allocate frozen escrow funds.
   - **Never guess balances or redirect stray deposits**: Use `DepositReconciler` to isolate stray or over-funded deposits strictly for return-to-sender (`returnTarget`).

### Intervention Tiers

| Tier | Meaning |
|---|---|
| `self_service` | Resolved by the authorized buyer, seller, restorer, or caller without operator, provider, or resolver intervention. |
| `operator_reconciliation` | Requires Pactum support/operations to inspect canonical ledger/projection state or reconcile leases/policies. |
| `provider_intervention` | **Requires escrow or RPC provider intervention** (outage restoration, contradictory state audit, quarantine clearance, escrow binding/conservation audit, or stray deposit return). |
| `resolver_intervention` | **Requires designated resolver intervention** (dispute allocation via `ResolverAllocator.resolve` or PACT-004 zero-overlap backup resolver rotation). |
| `issuer_intervention` | **Requires token issuer / recipient asset action** (trustline setup or `AUTH_REQUIRED` allow-listing followed by fresh `TokenRestrictionGuard.revalidate`). |

---

## 2. Cases Requiring Provider or Resolver Intervention

Support and contributors must escalate rather than retry locally whenever a failure falls into these categories:

### A. Provider Intervention Required (`provider_intervention`)

| Failure code(s) | Trigger | Required provider / operator action |
|---|---|---|
| `PROVIDER_OUTAGE` (`503`) | Escrow or Soroban RPC unreachable before or after broadcast | Keep circuit breaker open during outage; once provider recovers, run `IdempotentSettlementExecutor.reconcile` with the original `idempotencyKey` before allowing any retry. |
| `CONTRADICTORY_PROVIDER_STATE` (`409`), `CONTRADICTORY_CANONICAL_STATE` (`409`), `EXECUTION_QUARANTINED` (`409`) | Provider metadata or canonical inspection disagrees with persisted attempt state | Keep automated retries halted (`ATTEMPT_IN_FLIGHT`); operator + escrow provider verify raw Stellar Horizon effects and Soroban contract ledger entries before manually clearing quarantine with an audit record. |
| `ESCROW_NOT_BOUND` (`409`), `ESCROW_BALANCE_CONFLICT` (`409`), `CREDITED_AMOUNT_MISMATCH` (`409`) | Missing escrow binding, non-zero pre-funding balance, or credited balance mismatch | Engage escrow provider to verify binding and classify stray/excess deposits via `DepositReconciler` (return-to-sender only). |
| `RECOVERY_UNAUTHORIZED` (`403`) | Attempt to return quarantined stray/excess deposit to a non-sender or by an unauthorized actor | Provider/operator executes return-to-sender exclusively to `returnTarget`. |
| `TERMS_MISMATCH` (`409`), `PROVIDER_ROLE_MISMATCH` (`403`), `AMOUNT_MISMATCH` (`409`), `ASSET_MISMATCH` (`422`), `CONTRACT_MISMATCH` (`409`) | Provider escrow terms, role mapping, amount, asset, or contract disagrees with canonical accepted pact | Halt execution; audit escrow binding and pinned deployment manifest with the provider before re-preparing any transaction. |
| `FEE_ACCOUNTING_FAILED` (`409`), `FUND_CONSERVATION_VIOLATION` (`409`), `FUNDS_NOT_PRESERVED` (`409`) | Disclosed fee mismatch, conservation equation breach, or unverified post-failure balance preservation | **P0 halt**: freeze automated retries for the pact and audit `credited === released + refunded + agreedFees + remainingBalance` directly against raw Stellar ledger entries with the provider. |
| `TRANSFER_FAILED` (`409`), `UNSUPPORTED_PROVIDER_CAPABILITY` (`501`) | Low-level SAC/escrow transfer failure or unimplemented provider capability | Verify `fundsPreserved === true` and inspect provider/SAC diagnostics or provider capability matrix (`EscrowProviderBoundary`); never silently emulate missing features. |

### B. Resolver Intervention Required (`resolver_intervention`)

| Failure code(s) | Trigger | Required resolver action |
|---|---|---|
| `PACT_FROZEN` (`409`), `DELIVERY_DISPUTED` (`409`), `DISPUTE_ALREADY_OPEN` (`409`) | Active dispute freeze locks escrow and invalidates prior release authorizations | Designated resolver reviews evidence and executes `ResolverAllocator.resolve` with exact conservation (`sellerAmount + buyerAmount + fixedFee === pact.amount`). If the primary resolver exceeds SLA (`7200s`), operations rotates to a pre-approved PACT-004 zero-overlap backup resolver (see [`recovery-rehearsals.md`](./recovery-rehearsals.md)). |
| `RESOLVER_ROLE_REQUIRED` (`403`), `PACT_NOT_FROZEN` (`409`), `RECIPIENT_MISMATCH` (`422`), `ALLOCATION_SUM_MISMATCH` (`422`), `RESOLUTION_CONFLICT` (`409`) | Invalid resolver caller, non-frozen pact, third-party recipient, unbalanced split, or duplicate conflicting decision | Designated resolver verifies active freeze, sets recipients strictly to `pact.seller`, `pact.buyer`, and `pact.feeRecipient`, satisfies exact conservation, and never overwrites an already recorded allocation. |
| `REVISION_LIMIT_EXCEEDED` (`409`), `NO_SUPPORTED_REMEDY` (`409`), `ESCALATION_ACTION_NOT_AGREED` (`409`), `SILENCE_NOT_DELIVERY_PROOF` (`409`), `DESTINATION_INVALID` (`422`) | Policy remedy/revision cap exhausted, unagreed buyer-silence auto-release, missing delivery evidence, or permanently invalid destination account | When buyer/seller self-service or mutual cancellation cannot resolve the deadlock, open a dispute so the designated resolver can allocate funds cleanly. |

---

## 3. Complete Settlement Failure & Recovery Matrix

### 3.1 Funding & Deposit Reconciliation (`PACT-032`, `PACT-033`)

| Failure code | HTTP | Actor | Intervention | Safe recovery action | Expected effect |
|---|---:|---|---|---|---|
| `TERMS_NOT_ACCEPTED` | `409` | Buyer & Seller | `self_service` | Both buyer and seller explicitly accept the current `termsDigest` before funding. | Funding unlocks once both accept identical terms. |
| `FUNDING_STATE_CONFLICT` | `409` | Buyer | `self_service` | Refresh `fundingState`; only `awaiting_funding` pacts may initiate funding. | Prevents double-funding funded or closed pacts. |
| `INSUFFICIENT_FUNDS` | `409` | Buyer | `self_service` | Replenish buyer wallet (agreed amount + Stellar reserve/fee) and retry with the same `idempotencyKey` (reservation auto-released). | Zero partial credit; retry funds exact agreed escrow balance. |
| `ESCROW_NOT_BOUND` | `409` | Operator | `provider_intervention` | Bind accepted terms to a unique escrow address via PACT-031 boundary before funding/release. | Prevents interacting with an unbound escrow. |
| `FUNDING_IN_PROGRESS` | `409` | Buyer / Operator | `operator_reconciliation` | Do not use a new idempotency key. Wait or run `DepositReconciler` against chain state before retrying the original key. | Eliminates duplicate buyer deposits after ambiguous failures. |
| `ESCROW_BALANCE_CONFLICT` | `409` | Operator | `provider_intervention` | Classify unexpected pre-funding escrow balance via `DepositReconciler` and quarantine stray deposits for return-to-sender. | Stray funds never pollute pact funding accounting. |
| `CREDITED_AMOUNT_MISMATCH` | `409` | Operator | `provider_intervention` | Compare `expectedAmount` vs `observedBalance` with provider via `DepositReconciler` (shortfall vs over-funding excess). | Pact is never marked funded on wrong balance; excess tracked as recoverable. |
| `PARTIAL_FUNDING` | `409` | Buyer | `self_service` | Inspect `shortfall` from `DepositReconciler`; buyer deposits exact shortfall or reconciles return. | Pact stays `awaiting_funding` until exact balance is credited. |
| `RECOVERY_NOT_FOUND` | `404` | Operator | `operator_reconciliation` | List recoverable records via `DepositReconciler.listRecoverable(pactId)` to verify `recoveryId`. | Prevents marking nonexistent recovery records completed. |
| `RECOVERY_UNAUTHORIZED` | `403` | Sender / Provider | `provider_intervention` | Execute return-to-sender strictly to original `returnTarget` via authorized operator/provider. | Blocks redirection of quarantined third-party deposits. |
| `RECOVERY_ALREADY_COMPLETED` | `409` | Operator | `self_service` | Stop retrying; inspect persisted `recoveryTxHash` and `recoveredAt`. | Prevents double-returning an already refunded deposit. |

### 3.2 Delivery Revisions, Deadlines & Buyer Silence (`PACT-034`, `PACT-040`, `PACT-041`)

| Failure code | HTTP | Actor | Intervention | Safe recovery action | Expected effect |
|---|---:|---|---|---|---|
| `DELIVERY_EMPTY` | `422` | Seller | `self_service` | Attach non-empty delivery content and evidence digest and resubmit. | Valid revision recorded with verifiable digests. |
| `DIGEST_MISMATCH` | `422` | Caller | `self_service` | Reload latest revision or backup manifest and recompute SHA-256; abort restore if tampered. | Blocks approving swapped deliverables or tampered backups. |
| `REVISION_CONFLICT` | `409` | Seller | `self_service` | Reload history and retry with `expectedRevision = nextRevision` from error details. | Prevents lost updates from concurrent submissions. |
| `REVISION_LIMIT_EXCEEDED` | `409` | Buyer / Seller | `resolver_intervention` | Approve latest revision, mutually cancel, or open a dispute for resolver allocation. | Caps revision spam while keeping explicit resolution paths. |
| `REVISION_NOT_FOUND` | `404` | Buyer | `self_service` | Fetch delivery history and reference an existing revision number. | Prevents approving nonexistent revisions. |
| `STALE_REVISION` | `409` | Buyer | `self_service` | Review the latest revision and `contentDigest`, then approve the current revision number. | Binds approval strictly to the latest deliverable. |
| `APPROVAL_REQUIRED` | `409` | Buyer | `self_service` | Explicitly approve the latest revision (`workStatus === 'approved'`) before authorizing release. | Funds cannot leave escrow without buyer approval. |
| `CANONICAL_DUE_TIME_MISMATCH` | `409` | Operator | `operator_reconciliation` | Reconcile projection `dueAt` to the signed canonical pact due timestamp. | Deadline escalation evaluates against immutable agreed due time. |
| `DEADLINE_NOT_ELAPSED` | `409` | Buyer | `self_service` | Wait until `escalationDeadlineAt` / `nextEvaluationAt` from error details; do not tight-loop poll. | Preserves seller's full delivery and grace window. |
| `DELIVERY_ALREADY_SUBMITTED` | `409` | Buyer | `self_service` | Review submitted delivery to approve or open a dispute instead of no-delivery escalation. | Blocks false no-delivery refunds when work was delivered. |
| `NO_SUPPORTED_REMEDY` | `409` | Buyer / Seller | `resolver_intervention` | Check accepted policy remedies; use mutual cancellation or designated resolver dispute. | Blocks unagreed automated remedies. |
| `ESCALATION_NOT_AVAILABLE` | `409` | Buyer / Seller | `self_service` | Check `DeadlineEscalation.assess` eligibility (`not_due`, `delivered`, `not_funded`, `settled`, `frozen`). | Escalations open only when every precondition holds. |
| `DELIVERY_DISPUTED` | `409` | Designated Resolver | `resolver_intervention` | Route through dispute resolution (`ResolverAllocator.resolve`); release remains locked. | Prevents unilateral payout during active dispute. |
| `REVIEW_NOT_EXPIRED` | `409` | Seller | `self_service` | Wait until `reviewExpiresAt` elapses before invoking `BuyerSilenceEscalation`. | Protects buyer's full agreed review window. |
| `REVIEW_EXPIRY_INVALID` | `409` | Operator | `operator_reconciliation` | Verify canonical `submittedAt` and policy review window seconds; repair bad metadata. | Fails closed rather than computing invalid expiry. |
| `ESCALATION_ACTION_NOT_AGREED` | `409` | Seller | `resolver_intervention` | Check policy `buyerSilenceAction`; escalate to designated resolver when auto-release was not agreed. | Prevents unagreed buyer-silence auto-release. |
| `SILENCE_NOT_DELIVERY_PROOF` | `409` | Seller | `resolver_intervention` | Submit verifiable delivery revision first; silence alone cannot prove delivery or release funds. | Blocks payout claims without delivery proof. |

### 3.3 Token Restrictions & Failed Recipients (`PACT-042`)

| Failure code | HTTP | Actor | Intervention | Safe recovery action | Expected effect |
|---|---:|---|---|---|---|
| `TRUSTLINE_MISSING` | `422` | Seller / Buyer | `issuer_intervention` | Recipient submits `changeTrust` for pact asset, then runs `TokenRestrictionGuard.revalidate('ok')`. | Funds stay preserved; retry unlocks only after revalidation succeeds. |
| `TOKEN_NOT_AUTHORIZED` | `403` | Token Issuer | `issuer_intervention` | Recipient completes issuer `AUTH_REQUIRED` authorization, then runs `TokenRestrictionGuard.revalidate('ok')`. | Blind retries blocked while funds stay preserved in escrow. |
| `TRANSFER_FAILED` | `409` | Operator | `provider_intervention` | Verify `fundsPreserved === true`, diagnose SAC/trustline-limit failure with provider, fix cause, and run `revalidate('ok')`. | Eliminates silent retry loops; preserves escrow balance. |
| `ISSUER_REJECTED` | `422` | Token Issuer | `issuer_intervention` | Resolve issuer freeze/rejection or pivot to mutual cancellation / resolver refund to buyer. | Avoids repeated failures against issuer-blocked accounts. |
| `DESTINATION_INVALID` | `422` | Buyer / Seller | `resolver_intervention` | Fund recipient account above Stellar base reserve and revalidate, or resolve via dispute/mutual cancel if merged/invalid. | Protects escrow from failing against nonexistent accounts. |
| `REVALIDATION_REQUIRED` | `409` | Buyer / Seller | `self_service` | Fix underlying token restriction first and call `TokenRestrictionGuard.revalidate` until outcome is `ok`. | Enforces precondition verification before any retry. |
| `TOKEN_RESTRICTION` | `409` | Token Issuer | `issuer_intervention` | Read `TokenRestrictionGuard.state(pactId)`, fix classified restriction, and run fresh revalidation. | Keeps pact fail-closed until restriction clears. |
| `FUNDS_NOT_PRESERVED` | `409` | Operator | `provider_intervention` | **P0 halt**: audit raw Stellar ledger effects with escrow provider immediately. | Halts automation whenever balance preservation is unproven. |

### 3.4 Release Authorization, Idempotent Execution & Provider Boundary (`PACT-035`, `PACT-036`)

| Failure code | HTTP | Actor | Intervention | Safe recovery action | Expected effect |
|---|---:|---|---|---|---|
| `APPROVAL_INVALIDATED` | `409` | Buyer | `self_service` | Review why approval was invalidated (new revision or dispute) and re-approve current revision if appropriate. | Prevents stale approvals from moving funds. |
| `AUTHORIZATION_NOT_FOUND` | `404` | Buyer | `self_service` | Issue fresh release authorization via `ReleaseAuthorizer.authorizeRelease`. | Execution requires a persisted valid authorization. |
| `AUTHORIZATION_EXPIRED` | `409` | Buyer | `self_service` | Re-authorize release with a fresh TTL after verifying approved revision is current. | Expired authorizations cannot be replayed. |
| `AUTHORIZATION_INVALIDATED` | `409` | Buyer | `self_service` | Resolve blocking dispute/revision change before creating a new release authorization. | Invalidated authorizations stay permanently revoked. |
| `TERMS_MISMATCH` | `409` | Operator | `provider_intervention` | Audit discrepancy between provider escrow `termsDigest` and canonical accepted `termsDigest`. | Blocks payout if escrow disagrees with agreed terms. |
| `PROVIDER_ROLE_MISMATCH` | `403` | Operator | `provider_intervention` | Verify pinned `ProviderRoleMapping` matches accepted pact roles before preparing tx. | Prevents misrouted payout or role escalation. |
| `AMOUNT_MISMATCH` | `409` | Operator | `provider_intervention` | Reject mismatched envelope and rebuild from canonical `pact.amount`. | Prevents under-/over-payment or tampered envelopes. |
| `NETWORK_MISMATCH` | `422` | Caller | `self_service` | Align wallet and envelope passphrase with `pact.network`; discard mismatched XDR. | Prevents testnet/mainnet cross-signing. |
| `ASSET_MISMATCH` | `422` | Operator | `provider_intervention` | Audit provider escrow asset vs canonical `pact.asset`. | Prevents settling in wrong asset. |
| `CONTRACT_MISMATCH` | `409` | Operator | `provider_intervention` | Verify envelope targets `pact.escrowAddress` and pinned deployment manifest. | Blocks funds diversion to wrong contract. |
| `MALFORMED_TRANSACTION` | `422` | Caller | `self_service` | Discard corrupted XDR and re-prepare from canonical pact state. | Bad payloads never reach RPC broadcast. |
| `SEQUENCE_MISMATCH` | `409` | Caller | `self_service` | Reconcile prior attempt first; if not broadcast, fetch fresh sequence number and re-sign. | Stale sequence fails cleanly without double broadcast. |
| `TRANSACTION_TIMEOUT` | `409` | Operator | `operator_reconciliation` | Run `IdempotentSettlementExecutor.reconcile` against canonical RPC before any retry with the same key. | Confirms landed tx or safely unlocks retry without double payout. |
| `SIGNER_AUTHORITY_INVALID` | `403` | Caller | `self_service` | Sign with authorized actor wallet (`buyer`, `seller`, or `designated_resolver`) using active unrevoked authority. | Blocks unauthorized signers and admin diversion. |
| `REPLAY_DETECTED` | `409` | Operator | `operator_reconciliation` | Drop stale zombie worker attempt (fencing rejected) and read winning attempt state. | Preserves exactly-once settlement under worker crashes. |
| `RELEASE_IN_PROGRESS` | `409` | Caller / Operator | `operator_reconciliation` | Wait for active lease to settle or expire; reconcile after expiry rather than cancelling or double-submitting. | Serializes concurrent workers and blocks cancel races. |
| `CONTRADICTORY_PROVIDER_STATE` | `409` | Escrow Provider | `provider_intervention` | Hold retries; reconcile provider status against raw Horizon/Soroban ledger effects before clearing quarantine. | Prevents double payout on conflicting provider reports. |
| `ATTEMPT_IN_FLIGHT` | `409` | Operator | `operator_reconciliation` | Reconcile active/quarantined attempt against canonical RPC (and clear quarantine after audit if quarantined). | Prevents concurrent duplicate broadcasts. |
| `EXECUTION_QUARANTINED` | `409` | Operator | `provider_intervention` | Audit raw Horizon effects and Soroban contract ledger entries with provider before manually clearing quarantine. | Automated retries stay locked while state is ambiguous. |
| `PROVIDER_OUTAGE` | `503` | Escrow Provider | `provider_intervention` | Keep circuit breaker open; after recovery run `reconcile` with original `idempotencyKey`. | Pre-broadcast preserves balance; post-broadcast converges cleanly to `paid` with `submitCalls === 1`. |
| `CONTRADICTORY_CANONICAL_STATE` | `409` | Operator | `provider_intervention` | Cross-check primary/secondary Soroban RPC and Horizon effects; reject unapproved event sources. | Quarantines execution fail-closed rather than guessing. |
| `TRANSFER_NOT_CONFIRMED` | `409` | Operator | `operator_reconciliation` | Wait for finality and re-run `reconcile` for confirmed transfer event proof. | No paid receipt issued without on-chain transfer proof. |
| `FEE_ACCOUNTING_FAILED` | `409` | Operator | `provider_intervention` | Reconcile observed ledger fee deductions against disclosed policy fixed fee with provider. | Prevents silent fee drift or seller short-payment. |
| `FUND_CONSERVATION_VIOLATION` | `409` | Operator | `provider_intervention` | **P0 halt**: audit `credited === released + refunded + agreedFees + remainingBalance` against raw ledger. | Stops any conservation violation immediately. |
| `UNSUPPORTED_PROVIDER_CAPABILITY` | `501` | Operator | `provider_intervention` | Inspect `EscrowProviderBoundary` capability matrix; do not bypass missing capabilities. | Fails closed instead of silently dropping guarantees. |

### 3.5 Archived Soroban Storage Restoration (`PACT-046`)

| Failure code | HTTP | Actor | Intervention | Safe recovery action | Expected effect |
|---|---:|---|---|---|---|
| `RESTORE_REQUIRED` | `409` | Authorized Restorer | `self_service` | Call `ArchivedStorageRestoration.assess(pactId)`, pay explicit `restoreCost` via Soroban `RestoreFootprint` (`restore`), then call `retryAfterRestore`. | Evicted entry becomes live/restored and original action succeeds. |
| `RESTORE_NOT_AUTHORIZED` | `403` | Authorized Restorer | `self_service` | Submit restore using `authorizedRestorer` returned by `assess(pactId)`. | Enforces who is authorized to pay restoration cost. |
| `RESTORE_COST_MISMATCH` | `422` | Authorized Restorer | `self_service` | Refresh `restoreCost` via `assess(pactId)` and pass `declaredCost === restoreCost`. | Prevents unexpected restoration fee charges. |
| `RESTORE_ALREADY_IN_PROGRESS` | `409` | Authorized Restorer | `self_service` | Wait for in-flight `RestoreFootprint` confirmation or replay same `idempotencyKey`. | Avoids duplicate restore fee expenditure. |
| `PACT_NOT_ARCHIVED` | `409` | Caller | `self_service` | Skip restoration (`storageState` is already `live`/`restored`) and invoke pact action directly. | Avoids unnecessary restore transactions. |
| `RESTORE_NOT_FOUND` | `404` | Authorized Restorer | `self_service` | Call `assess` and initiate `restore` before attempting completion lookup. | Completion updates only an existing open restore record. |

### 3.6 Disputes, Resolver Allocation & Mutual Cancellation (`PACT-038`, `PACT-039`, `PACT-043`)

| Failure code | HTTP | Actor | Intervention | Safe recovery action | Expected effect |
|---|---:|---|---|---|---|
| `PACT_FROZEN` | `409` | Designated Resolver | `resolver_intervention` | Keep release/cancel blocked; designated resolver (or PACT-004 backup resolver) executes `ResolverAllocator.resolve`. | Funds remain frozen until conserved resolver allocation settles. |
| `PACT_NOT_FROZEN` | `409` | Designated Resolver | `resolver_intervention` | Confirm an active dispute freeze exists before calling `ResolverAllocator.resolve`. | Blocks resolver intervention on undisputed pacts. |
| `DISPUTE_ALREADY_OPEN` | `409` | Designated Resolver | `resolver_intervention` | Inspect active `DisputeRecord`, append evidence if needed, and await resolver allocation. | Single active dispute freeze maintained per pact. |
| `RESOLVER_ROLE_REQUIRED` | `403` | Designated Resolver | `resolver_intervention` | Sign strictly with `pact.resolverAddress` (or rotated PACT-004 backup resolver). | Blocks party or admin diversion of escrowed funds. |
| `RECIPIENT_MISMATCH` | `422` | Designated Resolver | `resolver_intervention` | Set `sellerRecipient = pact.seller`, `buyerRecipient = pact.buyer`, `feeRecipient = pact.feeRecipient`. | Eliminates third-party fund diversion. |
| `ALLOCATION_SUM_MISMATCH` | `422` | Designated Resolver | `resolver_intervention` | Ensure `sellerAmount + buyerAmount + fixedFee === pact.amount` with exact `fixedFee`. | Enforces exact fund conservation on split/payout/refund. |
| `RESOLUTION_CONFLICT` | `409` | Designated Resolver | `resolver_intervention` | Inspect existing `ResolutionAllocation`; do not overwrite an already recorded decision. | Guarantees a single immutable dispute resolution. |
| `CANCELLATION_NOT_MUTUAL` | `409` | Buyer & Seller | `self_service` | Obtain explicit consent from both buyer and seller bound to the same `stateDigest` and `refundDestination = pact.buyer`. | Prevents unilateral cancellation. |
| `CANCELLATION_IN_PROGRESS` | `409` | Buyer / Seller | `operator_reconciliation` | Wait for reserved mutual refund to settle or reconcile status with refund provider; block competing release. | Prevents race between refund and seller payout. |
| `CANCELLATION_STATE_MISMATCH` | `409` | Buyer & Seller | `self_service` | Recompute current `stateDigest` after delivery/lifecycle change and have both parties re-consent. | Invalidates stale cancellation consents. |
| `SETTLEMENT_ALREADY_APPROVED` | `409` | Buyer / Seller | `self_service` | Mutual cancellation is blocked once buyer approval/authorization exists; proceed with release or open dispute before execution. | Prevents mutual cancel from racing approved release. |

### 3.7 Lookup, Role, Policy, Idempotency & Input Guards

| Failure code | HTTP | Actor | Intervention | Safe recovery action | Expected effect |
|---|---:|---|---|---|---|
| `PACT_NOT_FOUND` | `404` | Caller | `self_service` | Verify `pactId` and network; refresh pact list. | No state change. |
| `POLICY_NOT_FOUND` | `409` | Operator | `operator_reconciliation` | Restore pinned `acceptedPolicy` version in registry; never substitute another policy. | Validation resumes under original accepted policy. |
| `POLICY_MISMATCH` | `409` | Operator | `operator_reconciliation` | Align caller/provider policy reference to immutable `acceptedPolicy`. | Prevents silent policy drift. |
| `SELLER_ROLE_REQUIRED` | `403` | Seller | `self_service` | Switch wallet to `pact.seller` and retry. | Enforces seller-only permissions. |
| `BUYER_ROLE_REQUIRED` | `403` | Buyer | `self_service` | Switch wallet to `pact.buyer` and retry. | Enforces buyer-only permissions. |
| `PACT_NOT_FUNDED` | `409` | Buyer | `self_service` | Complete exact-amount funding (`fundingState === 'funded'`) before delivery/release. | Blocks unfunded delivery or release. |
| `PACT_ALREADY_SETTLED` | `409` | Caller | `self_service` | Stop retrying; fetch terminal receipt (`released`, `refunded`, or `cancelled`). | Terminal settlement stays immutable. |
| `IDEMPOTENCY_KEY_REUSED` | `409` | Caller | `self_service` | Replay exact original payload with original key, or generate a new key for modified parameters. | Preserves safe idempotency without silent mutation. |
| `INVALID_REQUEST` | `400` | Caller | `self_service` | Fix invalid parameter (empty key, non-positive amount, malformed digest/address, missing KMS key). | Bad input fails closed cleanly. |
| `UNSUPPORTED_NETWORK` | `422` | Caller | `self_service` | Switch to policy-allowed network; never auto-fallback. | Prevents cross-network mistakes. |
| `UNSUPPORTED_ASSET` | `422` | Caller | `self_service` | Use policy allow-listed asset only. | Prevents unsupported asset binding. |
| `SECRET_MATERIAL_REJECTED` | `400` | Caller | `self_service` | Strip Stellar secret seeds (`S...`) / credentials, rotate exposed key immediately, retry with public keys only. | Keeps secret material out of logs and state. |

---

## 4. Five Supplied Failed-Transaction Diagnostic Walkthroughs

A reviewer can diagnose all five synthetic failed-transaction fixtures stored in [`fixtures/settlement-failure-recovery-matrix.json`](./fixtures/settlement-failure-recovery-matrix.json) either manually using the tables above or deterministically via CLI:

```bash
node scripts/ci/check-settlement-recovery-matrix.mjs diagnose
```

| Fixture ID | Observed Error | Operation | Authorized Actor | Intervention Tier | Provider / Resolver Required? | Safe Recovery Action | Expected Effect |
|---|---|---|---|---|---|---|---|
| `tx-fail-001` | `INSUFFICIENT_FUNDS` (`409`) | `ExactAmountFunding.fund` | `buyer` | `self_service` | No | Replenish buyer wallet to cover `250000000` stroops + fees, then retry with the same `idempotencyKey` (reservation auto-released). | Zero partial funding credited; exact agreed balance funded on retry. |
| `tx-fail-002` | `TRUSTLINE_MISSING` (`422`) | `TokenRestrictionGuard.recordFailure` | `seller_or_buyer` | `issuer_intervention` | No (recipient + issuer trustline) | Recipient adds trustline (`changeTrust`) for the USDC asset, then runs `TokenRestrictionGuard.revalidate('ok')` before retrying settlement. | `500000000` stroops stay preserved in escrow; blind retries stay blocked until fresh revalidation succeeds. |
| `tx-fail-003` | `CONTRADICTORY_CANONICAL_STATE` (`409`) | `IdempotentSettlementExecutor.reconcile` | `operator` | `provider_intervention` | **Yes (Provider + Operator)** | Hold automated retries (`quarantined`); operator + escrow provider verify raw Horizon/Soroban ledger effects for the `submitCalls=1` attempt before clearing quarantine. | Zero double payout; `75000000` stroops remain accounted for until canonical audit completes. |
| `tx-fail-004` | `RESTORE_REQUIRED` (`409`) | `ArchivedStorageRestoration.retryAfterRestore` | `authorized_restorer` | `self_service` | No | Assess pact to confirm `restoreCost` (`1200000` stroops) and `authorizedRestorer`, run Soroban `RestoreFootprint` via `restore(...)`, then retry via `retryAfterRestore`. | Archived entry becomes `restored` and original action executes cleanly without losing state. |
| `tx-fail-005` | `PACT_FROZEN` (`409`) | `ReleaseAuthorizer.executeRelease` | `designated_resolver` | `resolver_intervention` | **Yes (Designated Resolver)** | Keep buyer release and mutual cancel disabled; designated resolver (or PACT-004 backup resolver if primary exceeds SLA) executes `ResolverAllocator.resolve`. | `120000000` stroops stay frozen until conserved resolver allocation settles. |

---

## 5. Validation Commands & Observed Output

Run from the repository root (zero external dependencies, no network or secrets required):

```bash
node scripts/ci/check-settlement-recovery-matrix.mjs check
node scripts/ci/check-settlement-recovery-matrix.mjs diagnose
node --test scripts/ci/check-settlement-recovery-matrix.test.mjs
```

- **`check`**: Confirms 100% parity (all `90` `SettlementErrorCode` entries and HTTP statuses in `packages/settlement/src/errors.ts`), verifies every code appears in this document, verifies all relative links and cited repository paths exist, confirms all 5 failed-transaction fixtures diagnose cleanly, and enforces secret hygiene.
- **`diagnose`**: Prints the deterministic diagnosis table (actor, intervention tier, provider/resolver escalation flag, safe recovery action, expected effect) for all five supplied failed-transaction fixtures (`tx-fail-001` through `tx-fail-005`).
- **`node --test`**: Verifies matrix parity, fixture diagnosis, tamper/drift detection, and secret-hygiene rejection.
