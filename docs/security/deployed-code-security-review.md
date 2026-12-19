# Deployed-Code Security Review & Findings Gate (PACT-154 / #520)

- **Package Version:** `pact-154.v1`
- **Threat Model Reference:** `pact-004.v1` ([`funds-and-authority-threat-model.md`](./funds-and-authority-threat-model.md))
- **Machine-Readable Package:** [`fixtures/security-review-package.json`](./fixtures/security-review-package.json)
- **Automated Gate & Verifier:** [`security-review-gate.mjs`](./security-review-gate.mjs)
- **Adversarial & Regression Tests:** [`security-review-gate.test.mjs`](./security-review-gate.test.mjs)

## 1. Source & Artifact Provenance Mapping

Every deployed or release-gating component is mapped to an owner and verified by SHA-256 digest via `verifyReviewPackage(..., { verifyHashes: true })`:

| Artifact ID               | Repository Path                          | Security Layer                               | Owner                    |
| ------------------------- | ---------------------------------------- | -------------------------------------------- | ------------------------ |
| `registry-reentrancy`     | `contracts/registry/src/reentrancy.rs`   | Layer 1: Soroban Registry Contract           | `contracts-maintainers`  |
| `registry-lib`            | `contracts/registry/src/lib.rs`          | Layer 1: Soroban Registry Contract           | `contracts-maintainers`  |
| `pact-bridge`             | `contracts/pact_bridge/src/lib.rs`       | Layer 4: Non-custodial Escrow Bridge         | `contracts-maintainers`  |
| `timelock`                | `contracts/timelock/src/lib.rs`          | Layer 4: Upgrade Governance Timelock         | `contracts-maintainers`  |
| `settlement-threat-model` | `packages/settlement/src/threatModel.ts` | Layer 4: Settlement Authority & Replay Guard | `settlement-maintainers` |
| `backend-hardening`       | `backend/src/security/hardening.ts`      | Layer 2: Access & Supply-Chain Hardening     | `backend-maintainers`    |
| `scoped-signing`          | `backend/src/kms/scopedSigning.ts`       | Layer 2: Scoped Sponsor/Resolver KMS         | `backend-maintainers`    |
| `security-audit-ci`       | `.github/workflows/security-audit.yml`   | Supply-Chain CI Gate                         | `devops-security`        |
| `security-policy`         | `SECURITY.md`                            | Disclosure & Severity Policy                 | `security-maintainers`   |

## 2. Threat Model & Enforced Security Invariants

Building on `pact-004.v1` (`10` governed roles across `admin`, `timelock_admin`, `timelock_guardian`, `pause_guardian`, `resolver`, `provider`, `relayer`, `sponsor`, `buyer`, `seller` and `11` mapped fund-loss / stuck-fund / authority-escalation threat scenarios):

1. **On-Chain Reentrancy Guard (`contracts/registry/src/reentrancy.rs`):** Every state-mutating Soroban registry entry point acquires `reentrancy::enter(&env)` (`GuardKey::Locked`) before authorization/state transitions and releases `reentrancy::exit(&env)` on exit.
2. **Escrow Code-Hash Pinning (`contracts/pact_bridge/src/lib.rs`):** `PactBridge` pins provider `code_hash` with `immutable == true` and prevents duplicate escrow-to-pact reuse or post-acceptance escrow substitution.
3. **7-Day Timelock & Pause Separation (`contracts/timelock/src/lib.rs`, `contracts/registry/src/pausable.rs`):** Registry Wasm upgrades require a minimum `7`-day (`604800s`) timelock delay with guardian cancellation; `pause_guardian` is limited to `IntakePaused` and cannot block participant exits/refunds.
4. **AuthN/AuthZ Separation & Confused-Deputy Prevention (`AuthorityBoundaryGuard`, `ServiceAccessGuard`):**
   - Rejects expired credentials, future-dated issuance anomalies, and retired `keyVersion`s (`AUTHORIZATION_EXPIRED` / `STALE_CREDENTIAL`).
   - Enforces least-privilege action matrices and canonical account binding (`SIGNER_AUTHORITY_INVALID` / `ACCOUNT_MISMATCH`), plus post-acceptance immutability (`PACT_FROZEN`, `CONTRACT_MISMATCH`, `TERMS_MISMATCH`).
   - Rejects single-use credential `jti` replay (`REPLAY_DETECTED`) and serializes concurrent `(pactId, action)` mutations (`ATTEMPT_IN_FLIGHT`).
5. **Fail-Closed Redaction (`assertNoSecretMaterial`):** Rejects Stellar secret seeds (`S...`), private keys, tokens, or raw agreement fields from logs, error envelopes, and review packages without echoing sensitive values.
6. **CI Supply-Chain Audit (`.github/workflows/security-audit.yml`):** Enforces `npm audit` across `frontend`, `backend`, and `sdk/js`, and `cargo audit` in `contracts/`.

## 3. Findings Register & Launch Disposition Gate

Rule enforced by `security-review-gate.mjs`: any finding with `status: "open_unknown"`, `launchDisposition: "block_launch"`, or unresolved `critical`/`high` severity **blocks launch** (`launchReady = false`, CLI `--check-launch` exits `3`). Unknown remediations can never be marked `clear` (`UNSAFE_DISPOSITION`).

| Finding ID     | Severity | Component                                                                      | Summary                                                                                                                                                  | Owner                   | Status         | Launch Disposition     | Remediation / Verification Scope                                                                                                                                      |
| -------------- | -------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SEC-2026-001` | High     | `contracts/registry/src/lib.rs` & `contracts/Cargo.lock`                       | Baseline registry crate fails `cargo build`/`test` on `main` (`emit_settlement_lifecycle` mismatch and missing `pact_bridge` lockfile entry).            | `contracts-maintainers` | `open_unknown` | **`block_launch`**     | Fix baseline registry event signature and sync `Cargo.lock`; verify `cd contracts && cargo test --workspace --locked`.                                                |
| `SEC-2026-002` | High     | `backend/src/payments/errors.ts`                                               | Backend payment error map is missing `SettlementErrorCode` entries from `@pactum/settlement`, breaking strict TS test compilation for `service.test.ts`. | `backend-maintainers`   | `open_unknown` | **`block_launch`**     | Align `backend/src/payments/errors.ts` with `packages/settlement/src/errors.ts`; verify `cd backend && node -r ts-node/register --test src/payments/service.test.ts`. |
| `SEC-2026-003` | Medium   | `packages/settlement/src/threatModel.ts` & `backend/src/security/hardening.ts` | Single-process in-memory `seenJtis` and concurrency locks do not span multi-replica deployments.                                                         | `platform-security`     | `re_scoped`    | `re_scoped_post_pilot` | Permitted for single-instance pilot only; wire durable PostgreSQL `TransactionIntentStore` unique constraints before multi-replica scaling.                           |
| `SEC-2026-004` | Medium   | `frontend/src/features/pacts/privateClaimGate.ts`                              | Private-claim presentation UI requires independent cryptographic & privacy review (`PACT-149`) before activation.                                        | `zk-maintainers`        | `mitigated`    | `clear`                | Mitigated fail-closed: disabled by default unless `VITE_PRIVATE_CLAIM_CRYPTO_REVIEW_PASSED=true`.                                                                     |
| `SEC-2026-005` | Low      | `.github/workflows/`                                                           | Legacy workflow action references use major version tags instead of 40-char immutable commit SHAs.                                                       | `devops-security`       | `re_scoped`    | `re_scoped_post_pilot` | Scoped to release-promotion hardening (`PACT-138` / `#462`); verified via `auditSupplyChainPinning`.                                                                  |

### Residual Risks

- Until `SEC-2026-001` and `SEC-2026-002` are fixed and re-verified, `--check-launch` intentionally blocks production promotion (`exit 3`).
- Multi-replica backend deployments remain out of scope until `SEC-2026-003` (`TransactionIntentStore` backed replay/lock persistence) is promoted from pilot scope.

## 4. Reproducible Verification Commands

```bash
# Verify artifact existence, SHA-256 provenance, schema, and redaction rules
node docs/security/security-review-gate.mjs --verify-hashes --format markdown

# Enforce launch disposition gate (expected exit code 3 while SEC-2026-001/002 are open blockers)
node docs/security/security-review-gate.mjs --verify-hashes --check-launch

# Run automated review-gate + adversarial boundary test suite
node --test docs/security/security-review-gate.test.mjs

# Run backend access-control, provenance, and supply-chain hardening tests
cd backend && node --test src/security/hardening.test.ts
```
