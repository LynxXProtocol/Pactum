# Escrow Provider Compatibility Prototype on Testnet (`PACT-003` / `#474`)

**Rule alignment:** [`pact-002.v1`](./lifecycle-and-money-rules.md)  
**Primary module:** [`packages/settlement/`](../../packages/settlement/) ([`provider.ts`](../../packages/settlement/src/provider.ts), [`compatibility.ts`](../../packages/settlement/src/compatibility.ts))  
**Live verification script:** [`scripts/tools/verify-testnet-escrow-compat.mjs`](../../scripts/tools/verify-testnet-escrow-compat.mjs)

## 1. Exact Deployed Versions & Pinned Testnet Artifacts

| Artifact                          | Network                 | Deployed Reference / Version                                                                                        | Role in Payment Pacts                                                                  |
| --------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Stellar Testnet RPC               | `testnet`               | `https://soroban-testnet.stellar.org` (pinned ledger `6292302`, live verified `6313758` at close time `1797592445`) | Chain simulation, submission, and canonical ledger reads                               |
| Testnet USDC Asset                | `testnet`               | `USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`                                                     | Primary stablecoin settlement asset                                                    |
| Pactum Registry                   | `testnet`               | `CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E` (`pact-009.v1`)                                          | Commitment terms-hash & reputation registry (non-custodial)                            |
| Pactum Bridge (`PactBridge`)      | `contracts/pact_bridge` | [`contracts/pact_bridge/src/lib.rs`](../../contracts/pact_bridge/src/lib.rs)                                        | Immutable provider `code_hash` pinning and unique `pact_id <-> escrow_address` binding |
| Trustless Work Single-Release API | `testnet`               | `https://dev.api.trustlesswork.com` (OpenAPI `1.0`, `38` paths)                                                     | External Soroban escrow deployer & lifecycle XDR generator                             |
| Trustless Work Multi-Release API  | `testnet`               | `https://dev.api.trustlesswork.com` (OpenAPI `1.0`)                                                                 | Milestone-based escrow deployer & lifecycle XDR generator                              |

## 2. Exercised Lifecycle Matrix (`deploy / fund / approve / release / refund / dispute`)

| Operation | Trustless Work Single-Release (`tw-single-release@1.0`)                           | Guarded Trustless Work (`tw-single-release@1.0+pact-bridge`)          | Pactum Registry (`pact-009.v1`)                 | Pactum Native Escrow (`pact-002.v1`)                       |
| --------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------- |
| `deploy`  | `POST /deployer/single-release` -> unsigned XDR                                   | Bound via `PactBridge.bind_escrow_v2` + immutable `code_hash`         | Unsupported (`UNSUPPORTED_PROVIDER_CAPABILITY`) | Supported                                                  |
| `read`    | `GET /helper/get-escrow-by-contract-ids`                                          | Canonical snapshot verified vs binding                                | `get_commitment` (no balance)                   | Supported                                                  |
| `fund`    | `POST /escrow/single-release/fund-escrow` (unbounded `number`)                    | `ExactAmountFunding` enforces `0n -> pact.amount`                     | Unsupported                                     | Supported (`i128` exact amount)                            |
| `approve` | `POST /escrow/single-release/approve-milestone` (boolean flag only)               | `ReleaseAuthorizer` binds to `termsDigest + revision + contentDigest` | Unsupported                                     | Supported (digest-bound)                                   |
| `release` | `POST /escrow/single-release/release-funds` (`releaseSigner` only)                | `IdempotentSettlementExecutor` + verified XDR envelope                | Unsupported                                     | Supported                                                  |
| `dispute` | `POST /escrow/single-release/dispute-escrow` (parties only; **resolver blocked**) | Parties on-chain + `DisputeFreezeCoordinator` for resolver freeze     | `dispute` (legacy status only)                  | Supported (buyer, seller, resolver)                        |
| `refund`  | **Missing standalone refund** (must dispute + `resolve-dispute`)                  | Routed through `MutualCancellationCoordinator` / `resolve-dispute`    | Unsupported                                     | Supported (native zero-fee mutual cancel + dispute refund) |

## 3. Role Mapping (`pact-002.v1` ↔ Provider Roles)

Validated fail-closed by `validateTrustlessWorkRoleMapping` in [`packages/settlement/src/compatibility.ts`](../../packages/settlement/src/compatibility.ts) and [`validateProviderRoleMapping`](../../packages/settlement/src/release.ts#L667):

| Pactum Role (`pact-002.v1`) | Trustless Work Role(s)        | Enforcement Rule                                                                                                     |
| --------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `buyer`                     | `approver`, `releaseSigner`   | Both MUST equal `pact.buyer`. Seller or platform holding `releaseSigner` fails closed with `PROVIDER_ROLE_MISMATCH`. |
| `seller`                    | `serviceProvider`, `receiver` | Both MUST equal `pact.seller`.                                                                                       |
| `resolver`                  | `disputeResolver`             | MUST equal `pact.resolver` when configured and NEVER collide with `buyer` or `seller`.                               |
| `feeRecipient` / platform   | `platformAddress`             | Valid address distinct from `disputeResolver`; cannot hijack `releaseSigner`.                                        |

**Observed provider restriction:** On Trustless Work testnet OpenAPI (`POST /escrow/single-release/dispute-escrow`), error responses explicitly enforce `"The dispute resolver cannot dispute the escrow"`. `pact-002.v1` permits the designated resolver to open a dispute, so resolver-initiated freezes must be enforced in Pactum's `DisputeFreezeCoordinator` when using Trustless Work.

## 4. Fees & Fund Conservation

| Provider Profile       | Testnet Protocol Fee | Mainnet Protocol Fee | Max Platform Fee           | Zero-Fee Mutual Cancel                                                                        | Network Fee Source |
| ---------------------- | -------------------- | -------------------- | -------------------------- | --------------------------------------------------------------------------------------------- | ------------------ |
| Trustless Work (`1.0`) | `0 bps` (`0%`)       | `30 bps` (`0.3%`)    | `9900 bps` (`99%`)         | **No** (no standalone zero-fee cancel; `resolve-dispute` rejects `<= 0` distribution amounts) | Caller gas (`XLM`) |
| Pactum Native Escrow   | `0 bps`              | `0 bps`              | `1000 bps` (policy-pinned) | **Yes** (`buyerRefund === pact.amount`, `0n` fee)                                             | Caller gas (`XLM`) |

All settlement and resolution allocations must conserve principal strictly:

$$\text{sellerNet} + \text{buyerRefund} + \text{protocolFee} + \text{platformFee} = \text{escrowPrincipal}$$

Network transaction fees must never be drawn from escrowed principal.

## 5. `G` vs `C` Account Support Matrix

| Account Dimension                | Trustless Work (`tw-*@1.0`)                                                                                                                                                                                             | Pactum Registry (`pact-009.v1`)        | Pactum Native Escrow (`pact-002.v1`)                                 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------- |
| `G...` Ed25519 accounts          | Supported (`signer`, all roles, Horizon trustlines)                                                                                                                                                                     | Supported                              | Supported                                                            |
| `C...` Soroban contract accounts | **Unsupported** (API schemas & `/helper/set-trustline` assume `G...` source/trustline accounts)                                                                                                                         | Supported (`Address` + `require_auth`) | Supported (`soroban_check_auth`, `sep43_auth_entry`, SAC `transfer`) |
| Boundary behavior                | [`EscrowProviderBoundary`](../../packages/settlement/src/provider.ts) defaults to `signerTypes: ['G']` and rejects `C...` signers with `403 SIGNER_AUTHORITY_INVALID` unless `accountSupport` explicitly enables `'C'`. | N/A (registry only)                    | Accepts `'G'` and `'C'` signers via `isValidEscrowAddress`.          |

## 6. Missing Semantics & Go / No-Go Verdict

| Provider Profile                        | Verdict              | Blocking / Mitigable Gaps                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `trustless-work-single-release` (raw)   | **`no_go`**          | Blockers: `MISSING_STANDALONE_REFUND`, `NO_ZERO_FEE_MUTUAL_CANCEL`, `APPROVAL_NOT_DIGEST_BOUND`, `MUTABLE_ESCROW_UPDATE_EXPOSED`, `NO_PARTIAL_FUNDING_GUARD`. Mitigable: `RESOLVER_CANNOT_OPEN_DISPUTE`, `C_ACCOUNT_SIGNER_UNSUPPORTED`, `FLOAT_AMOUNT_SCHEMA`.                                                                                  |
| `trustless-work-single-release-guarded` | **`conditional_go`** | Safe **only** for a `G`-account-only pilot when wrapped behind `PactBridge` (immutable `code_hash`), `ExactAmountFunding`, `ReleaseAuthorizer`, `DisputeFreezeCoordinator`, XDR `i128` verification via `verifyPreparedEscrowEnvelope`, and explicit policy disclosure that mutual cancellation requires dispute/resolver or non-zero fee rules. |
| `pactum-registry` (standalone)          | **`no_go`**          | `MISSING_ESCROW_CUSTODY` — `Registry` stores commitment hashes and dispute stakes, not buyer-funded agreement escrows.                                                                                                                                                                                                                           |
| `pactum-native-escrow` (target)         | **`go`**             | Satisfies all `pact-002.v1` invariants natively: digest-bound approval, zero-fee mutual cancellation, resolver dispute opening, `i128` exact-amount funding, and `G`/`C` account support.                                                                                                                                                        |

## 7. Rollback & Recovery Procedures

- **Ambiguous submission / provider outage (`503 PROVIDER_OUTAGE`):** Never blindly clear the idempotency reservation or resubmit a deposit/release. Call `EscrowProviderBoundary.reconcileAfterOutage` to inspect canonical ledger/escrow state first:
  - If canonical state already reflects `funded` (with exact `targetAmount`) or `released`/`refunded` (with `0n` remaining balance), recover the receipt without broadcasting a second transaction.
  - If terminal status contradicts remaining balance (`released`/`refunded` with `fundedAmount !== 0n`), fail closed with `CONTRADICTORY_PROVIDER_STATE` and quarantine for manual reconciliation.
- **Role or envelope tampering:** Reject before signing via `validateTrustlessWorkRoleMapping` and `verifyPreparedEscrowEnvelope`; rotate/revoke compromised provider versions in `PactBridge.revoke_provider`.

## 8. Reproduction & Validation Commands

```bash
# 1. Deterministic TypeScript check, Vitest suite, and package build
npm run ci --workspace=packages/settlement

# 2. Read-only live Stellar Testnet + Trustless Work OpenAPI probe (no keys, no mutations)
node scripts/tools/verify-testnet-escrow-compat.mjs

# 3. Offline fixture verification
node scripts/tools/verify-testnet-escrow-compat.mjs --offline
```

## Contract ABI repair and rollout

The V2 bridge entrypoint `bind_escrow_v2` groups the provider address, version and code hash in a `ProviderIdentity` contract value. The signed binding still includes each of these fields. Update callers and regenerate bindings together with the contract deployment. The old entrypoint is not available on the V2 contract.

Registry provider pinning and verification use provider-specific V2 entrypoints. Pinning and explicit quarantine require the configured upgrade admin. A failed verification cannot persist quarantine because Soroban rolls back failed invocations. An authorized operator must submit the separate quarantine transaction. Verification compares the supplied hash with the stored pin and does not independently discover a deployed provider's executable hash.

The existing V1 lifecycle event remains on `stlmtv1`. The separate V2 receipt codec uses fixed-size identifiers. Registry error spec groups preserve the original numeric error values. Consumers should verify their generated bindings against the deployed contract spec before switching traffic.

For a rollout, deploy and verify the new Wasm on testnet, compare its hash and ABI with the reviewed artifacts, then configure the authorized governance path and update SDK clients. Existing deployments retain their original ABI until an authorized upgrade or new deployment. Stop traffic on a mismatch and reconcile existing bindings before migrating any funds. No deployment or migration is performed by this change.
