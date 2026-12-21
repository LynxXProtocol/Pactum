# Pinned Artifact Verification: Authorization and Conservation (PACT-051 / #415)

This harness verifies Pactum Payment Pacts authorization and funds conservation
assumptions against pinned deployed-artifact descriptors before application
integration. It records artifact SHA-256 hashes and before/after evidence for
every state transition, including rejected transitions.

The harness is offline and deterministic. It uses synthetic public role keys,
the committed testnet fixtures, and pinned contract ABI/source artifacts. It
makes no RPC calls and contains no secrets, private keys, seeds, tokens, or
private agreement data.

## Files

| Path | Purpose |
| --- | --- |
| `artifacts/local-host-provider.artifact.json` | Pinned descriptor: testnet registry contract ID, ABI hashes, ABI file hashes, contract source hashes, fixture hashes, provider identity, and compatibility assumptions. |
| `artifacts/authorization-conservation-evidence.json` | Committed deterministic evidence: artifact hashes, role addresses, fixtures coverage, all transitions, before/after state and balances, invariants, and evidence digest. |
| `local-host-provider.mjs` | Deterministic local-host escrow provider bound to the pinned registry and `pact_bridge` ABI artifacts. Methods and contract error names are resolved from the loaded ABI; drift fails closed. |
| `verify-artifacts.mjs` | Artifact loader/validator, scenario runner, evidence generator/checker, and CLI. |
| `verify-artifacts.test.mjs` | Automated `node:test` coverage for determinism, role coverage, authorization failures, conservation, drift detection, secret hygiene, and CLI exit codes. |

## Commands

From the repository root:

```bash
node tests/payment-pacts/verify-artifacts.mjs run
node tests/payment-pacts/verify-artifacts.mjs run --json
node tests/payment-pacts/verify-artifacts.mjs generate --out tests/payment-pacts/artifacts/authorization-conservation-evidence.json
node tests/payment-pacts/verify-artifacts.mjs check --file tests/payment-pacts/artifacts/authorization-conservation-evidence.json
```

Or from `tests/payment-pacts/`:

```bash
npm run verify:artifacts
npm run generate:artifacts
npm run check:artifacts
npm run test:artifacts
```

Exit codes: `0` success, `1` artifact/evidence/verification failure, `2` usage
error.

### Observed validation

Observed on Node v22 with the committed artifacts:

```text
$ node tests/payment-pacts/verify-artifacts.mjs generate --out tests/payment-pacts/artifacts/authorization-conservation-evidence.json
Wrote evidence: tests/payment-pacts/artifacts/authorization-conservation-evidence.json

$ node tests/payment-pacts/verify-artifacts.mjs check --file tests/payment-pacts/artifacts/authorization-conservation-evidence.json
OK: committed evidence matches deterministic output (5 scenarios, 74 transitions, digest f322617a59b2eddc2eb65f386cca3ede46aa746eb34bfdd687823a193a541a35).

$ node tests/payment-pacts/verify-artifacts.mjs run
OK: 5/5 scenarios, 74 transitions (37 accepted, 37 rejected), roles: admin, buyer, escrow, outsider, resolver, seller
Evidence digest: f322617a59b2eddc2eb65f386cca3ede46aa746eb34bfdd687823a193a541a35
```

## Scenarios

Each scenario resets the local-host provider and records every transition,
including setup, authorization failures, and edge cases.

| Scenario | Transitions | Focus |
| --- | ---: | --- |
| `registry_lifecycle_every_role` | 20 | Registry initialize, create, attest, dispute, and resolve authorization for buyer, seller, resolver, admin, and outsider; invalid outcomes/transitions; expired/pending state handling. |
| `bridge_funding_release_conservation` | 18 | `pact_bridge` initialize, provider registration, dual-party binding, duplicate binding, escrow-only `mark_funded`, idempotent funding, buyer-authorized release, and escrow-only finalization. |
| `escrow_refund_conservation` | 13 | Buyer+seller mutual refund authorization, outsider rejection, cancel-binding rejection on funded state, full refund conservation, and replay rejection. |
| `escrow_split_conservation` | 11 | Resolver-only split authorization, non-conserving/negative split rejection, conserving seller/buyer/fee allocation, and replay rejection. |
| `unfunded_cancel_and_binding_failures` | 12 | Same-party and wrong-provider-identity binding rejection, unfunded cancellation, invalid post-cancel funding state, and release of an unfunded escrow. |

Every accepted and rejected transition records:

- contract, method, actor role, and signer roles;
- expected and actual outcome plus pinned ABI error kind/name/code;
- state before and after (initialization flags, commitment statuses, binding statuses);
- escrow balances before and after (`credited`, `released`, `refunded`, `fees`, `remaining`);
- conservation and atomicity checks;
- a SHA-256 digest of the canonical transition evidence.

## Invariants

- `artifact_hashes_verified`: pinned registry and `pact_bridge` ABI hashes, ABI
  file hashes, contract source hashes, fixture data hash, fixture manifest hash,
  and testnet manifest alignment all match.
- `abi_interface_verified`: every called method exists in the pinned ABI or
  provider artifact, and every contract error name exists in the pinned ABI.
- `every_role_exercised`: `admin`, `buyer`, `escrow`, `outsider`, `resolver`,
  and `seller` all appear as actor or signer.
- `authorization_boundaries_enforced`: every rejected transition matches its
  expected host authorization or contract/provider error.
- `funds_conservation`: `credited === released + refunded + fees + remaining`
  for every transition and every scenario.
- `rejected_transitions_atomic`: rejected calls restore pre-call state and
  balances exactly.
- `state_transition_evidence_complete`: every transition has before/after state,
  balances, and a SHA-256 evidence digest.
- Secret hygiene is enforced on artifacts and reports (`S...` seeds and
  forbidden secret field names fail closed).

## Pinned artifact assumptions and dependencies

- **Testnet pinned, mainnet excluded.** The registry contract ID is the pinned
  public testnet deployment from `config/networks/testnet.json`. The harness is
  offline; no live RPC is required or allowed.
- **PACT-028 / PACT-043:** fixture roles, pact states, and lifecycle/money rules
  from `tests/payment-pacts/fixtures/` and
  `docs/payment-pacts/lifecycle-and-money-rules.md` define the scenario model.
- **PACT-045:** live Wasm `codeHash` values are intentionally `null` with
  `codeHashStatus: "pending-pact-045"`. ABI, ABI-file, contract-source, and
  fixture hashes are pinned now so drift fails closed until the reproducible
  build digest exists.
- **PACT-047:** the real-authorization Rust harness in `src/lib.rs` remains the
  owner of Soroban `__check_auth` and callback tests. This harness does not
  duplicate that boundary; it verifies the pinned on-chain authorization matrix
  and conservation through the local-host provider.
- **PACT-048:** conservation uses the same equation as `@pactum/settlement` and
  the recovery rehearsals. This harness records the evidence against the pinned
  contract artifacts rather than replacing settlement ownership.
- **Admin and provider roles.** In the local-host scenario, `admin` uses a
  committed test-only public key from `roles.js` (network-agnostic) and `escrow`
  uses the pinned local-host escrow contract address. The fixture buyer, seller,
  and resolver use the committed testnet fixture keys. All keys are test-only
  and must never be used with real funds.
- **Interface drift.** Changing contract source, ABI manifests, fixture data, or
  the pinned testnet manifest requires regenerating
  `authorization-conservation-evidence.json`; `check` fails closed on drift.
