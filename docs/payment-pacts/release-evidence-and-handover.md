# Payment Pacts Release Evidence & Contributor Handover (`#390`)

This document consolidates the reviewed artifacts, fulfilled roadmap items,
pinned deployment manifests, open pre-mainnet gaps, Stellar/Soroban integration
architecture, and contributor handover procedures for **Pactum Payment Pacts**.

> **Scope & Honesty Notice:** This handover reflects only what is checked into
> and verifiable from this repository. It makes **no** reward, grant, or SCF
> funding guarantees, and explicitly distinguishes testnet/fixture-verified
> components from items still pending pre-mainnet sign-off.

---

## 1. Reviewed Artifacts Index

| Area | Artifact | Purpose / Verification |
| --- | --- | --- |
| **HTTP API & OpenAPI** | [`docs/payment-pacts/openapi.json`](./openapi.json), [`examples.md`](./examples.md), [`examples.json`](./examples.json) | Versioned OpenAPI `3.0.3` spec and contract-validated buyer/seller request/response fixtures |
| **Lifecycle & Money Rules** | [`docs/payment-pacts/lifecycle-and-money-rules.md`](./lifecycle-and-money-rules.md), [`status-mapping.md`](./status-mapping.md) | Canonical `pact-002.v1` state transitions, conservation of principal, and error mapping |
| **Escrow Provider Compatibility** | [`docs/payment-pacts/escrow-provider-compatibility.md`](./escrow-provider-compatibility.md) | Testnet Trustless Work vs Pactum Native Escrow compatibility & go/no-go verdicts (`PACT-003`) |
| **Wallet Capabilities & Recovery** | [`docs/payment-pacts/wallet-support-and-recovery-matrix.md`](./wallet-support-and-recovery-matrix.md), [`docs/wallet-recovery.md`](../wallet-recovery.md) | Provider signing capabilities (`PACT-065`), second-device authority & revocation invariants (`PACT-057`) |
| **Paid-History Reputation** | [`docs/paid-history-reputation.md`](../paid-history-reputation.md), [`sdk/js/src/paidHistory.ts`](../../sdk/js/src/paidHistory.ts), [`sdk/js/src/payments/reputation-example.ts`](../../sdk/js/src/payments/reputation-example.ts) | `pact-005.v1` paid-history policy, `pact-119.v1` uncertainty envelope, and read-only consumer integration (`#384`) |
| **Product Walkthrough Validation** | [`docs/product/payment-pacts/README.md`](../product/payment-pacts/README.md), [`decision.md`](../product/payment-pacts/decision.md) | Reproducible walkthrough harness (`validate.mjs` + 16 unit tests); mechanics `proceed`, product `change` pending real-world walkthroughs |
| **Security & Threat Model** | [`docs/security/funds-and-authority-threat-model.md`](../security/funds-and-authority-threat-model.md), [`docs/security/production-hardening.md`](../security/production-hardening.md) | Threat model for escrow custody, signer authority, and replay/tampering mitigations |
| **Network Manifests** | [`config/networks/testnet.json`](../../config/networks/testnet.json), [`config/networks/mainnet.json`](../../config/networks/mainnet.json) | Pinned per-environment RPC URLs, network passphrases, ABI hashes, and review metadata |

---

## 2. Deployment Versions & Contract Manifest State

Sourced verbatim from [`config/networks/testnet.json`](../../config/networks/testnet.json)
and [`config/networks/mainnet.json`](../../config/networks/mainnet.json)
(`schemaVersion: 1`):

| Network | Contract | Contract ID | Crate / Version | ABI Version | Wasm `codeHash` | Artifact Review |
| --- | --- | --- | --- | --- | --- | --- |
| `testnet` | `registry` | `CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E` | `registry@0.1.0` (schema v2) | `1.0.0` | `null` (pending PACT-045/051) | `pending` (`signedOff: false`) |
| `testnet` | `pact_bridge` | `null` (not yet pinned) | `pact_bridge@0.1.0` | `1.0.0` | `null` | `pending` (`signedOff: false`) |
| `testnet` | `timelock` / `state_channel` / `fraud_verifier` | `null` | `0.1.0` | `1.0.0` | `null` | `pending` (`signedOff: false`) |
| `mainnet` | All contracts | `null` (`exclude-contract-id-until-artifact-review-signed-off`) | `0.1.0` | `1.0.0` | `null` | `pending` (`signedOff: false`) |

- **Testnet RPC:** `https://soroban-testnet.stellar.org` (passphrase: `Test SDF Network ; September 2015`)
- **Testnet USDC reference:** `USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
- **SDK package:** `@pactum/sdk@0.1.0` (`@stellar/stellar-sdk@^16.2.0`)

---

## 3. Fulfilled Issues & Remaining Pre-Mainnet Gaps

### Fulfilled Milestones (Verified in Repository)

- **Core Domain & Money Rules (`packages/domain`, `packages/settlement`):** `pact-002.v1` lifecycle, exact `BigInt` principal conservation, idempotency, optimistic revision concurrency, and unified error envelopes.
- **Wallet Capability & Authority Layer (`packages/wallet`):** Provider capability matrix (`PACT-065`), fail-closed `WalletSigningGuard`, persistent attempt lifecycle (`PACT-060`), sequence-aware submission coordination (`PACT-063`), and second-device recovery invariants (`PACT-057`), now consolidated in [`wallet-support-and-recovery-matrix.md`](./wallet-support-and-recovery-matrix.md) (`#372`).
- **Paid-History & Read-Only Reputation (`sdk/js`, `backend/src/reputation/paid-history`):** `pact-005.v1` category/threshold rules, `pact-119.v1` uncertainty envelope, `PaidHistoryClient`, and runnable read-only consumer example (`#384`).
- **API & Binding Artifacts (`docs/payment-pacts/`, `sdk/js/src/payments/`):** OpenAPI `3.0.3` snapshot, deterministic API examples, and checked TypeScript contract bindings.

### Remaining Gaps Blocking Mainnet Cutover

| Gap / Tracking ID | Current State | Required Before Mainnet |
| --- | --- | --- |
| **PACT-045 / PACT-051** (Reproducible Wasm builds & signed-off artifact review) | `codeHash: null` and `artifactReview.signedOff: false` in `config/networks/*.json`. | Reproducible Soroban Wasm build hashes verified against on-chain executables and signed off by maintainers. |
| **PACT-056** (Live WebAuthn & on-chain authority registry) | `packages/wallet` integrates through `PasskeyProvider` and `AuthorityChainAdapter` interfaces using deterministic fixtures. | Replace fixture adapters with audited WebAuthn and deployed Soroban authority registry contract. |
| **PACT-117** (Live settlement event projector) | Paid-history policy evaluates final-record fixtures (`backend/src/reputation/paid-history/`). | Wire live Horizon/Soroban settlement ingestion into `PaidPactRecordRepository`. |
| **Consented Real-World Walkthroughs** | `docs/product/payment-pacts/decision.md` records `mechanics: proceed`, `product: change` (synthetic evidence only). | Complete consented real-world buyer/seller walkthroughs before treating synthetic dry runs as demand validation. |
| **PACT-012 / PACT-144 / PACT-157–159** (Pilot sign-off & handover dependencies) | Interface contracts, compatibility policy, and release evidence structure are documented here. | Attach final signed-off pilot telemetry and production runbook sign-offs once testnet pilot executes. |

---

## 4. Stellar / Soroban Integration Narrative

Pactum integrates with the Stellar ecosystem strictly through non-custodial,
verifiable primitives:

1. **Soroban Smart Contracts (`contracts/registry`, `contracts/pact_bridge`):**
   Commitment terms hashes, dispute states, and immutable escrow provider code
   hashes (`bind_escrow_v2`) are anchored on Soroban. No private agreement text
   or user secret key is ever written on-chain.
2. **Wallet & Signing Safety (`packages/wallet`):** Transactions are simulated
   and verified against the expected network passphrase and canonical economic
   intent hash before and after wallet signing across Freighter, Albedo, Ledger,
   and Web3Auth.
3. **Read-Only Public Verification (`@pactum/sdk`):** External integrators can
   verify paid-history profiles (`pact-005.v1`) and consented public completion
   receipts (`pact-public-receipt.v1`) over unauthenticated `GET` requests
   without privileged keys, inspecting explicit evidence type and sample size
   rather than relying on opaque scores.

This narrative describes only verified technical integration points in the
codebase and makes no claims regarding Stellar Community Fund (SCF) evaluation,
award status, or future funding outcomes.

---

## 5. Contributor Handover & Verification Commands

### Attribution & Governance

- Codebase, contracts, SDK, and documentation are maintained collaboratively by
  the `LynxXProtocol/Pactum` maintainers and open-source contributors (see git
  history and [`CONTRIBUTING.md`](../../CONTRIBUTING.md)).
- Follow [`CONTRIBUTING.md`](../../CONTRIBUTING.md) for branching, PR review,
  and security disclosure rules. Never commit secrets, private agreement terms,
  or unverified mainnet contract IDs.

### Clean-Checkout Verification Commands

```bash
# 1. Validate Payment Pacts walkthrough harness & decision artifacts (Node stdlib only)
node docs/product/payment-pacts/validate.mjs
node --test docs/product/payment-pacts/validate.test.mjs

# 2. Run the read-only reputation integration example (fixture mode, no keys required)
node sdk/js/examples/read-only-reputation.mjs

# 3. Run automated tests for the read-only reputation integration example & wallet matrix
node --test sdk/js/tests/reputation-integration-example.test.mjs

# 4. Verify checked-in SDK contract bindings (when dependencies are installed)
npm --prefix sdk/js run bindings:check
```

