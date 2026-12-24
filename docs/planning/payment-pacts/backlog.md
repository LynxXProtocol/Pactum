# Proposed Pactum issue backlog

Review draft. Local PACT IDs are planning identifiers, not GitHub issue numbers. 160 slots / 25,000 reserved points. Only PACT-059 maps to an existing issue (#349); 159 are candidate new issues. Do not activate blocked issues. Points are provisional estimates of this specific scope, not a requirement to exhaust a budget.

Every implementation PR includes relevant tests, docs and migration notes within its scope. Validation tasks below target distinct cross-component, adversarial, usability or operational evidence. Reviewers may resize issues when new evidence warrants it; preserve meaningful scope rather than forcing the count.

Proposed directories are future locations; existing paths identify starting points, not a claim that each feature is implemented there. Follow the approved architecture and phase gates.

## Phase 0: Product rules and feasibility

Exit gate: Signed-off lifecycle, credible buyer/seller evidence, provider compatibility and dispute policy.

### PACT-001 — Validate the payment-link prototype with buyers and sellers

**Medium · 150 points · draft-not-published**

**Why:** Test whether both parties will use funded agreements on real work.

**Depends on:** No code dependency; requires approval of this roadmap before assignment.

**Starting points:** docs/planning/payment-pacts/architecture.md
**Planned location:** docs/product/ (proposed)

**Scope and acceptance:**

- [ ] Record five consented walkthroughs across both roles and objections to reserving funds
- [ ] Publish observed task completion and a proceed/change decision without inventing demand

**Boundary:** Exclude unrelated audiences, lending and marketplace discovery.

**Validation / PR evidence:** Review anonymized notes and prototype recordings. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-002 — Specify the pact lifecycle and authorization matrix

**Medium · 150 points · draft-not-published**

**Why:** Prevent contradictory money rules across components.

**Depends on:** No code dependency; requires approval of this roadmap before assignment.

**Starting points:** frontend/src/lib/api.ts; backend/src/schemas/commitment.ts; contracts/registry/src/lib.rs
**Planned location:** packages/domain/ (proposed)

**Scope and acceptance:**

- [ ] Cover every state/action/actor pair and immutable accepted fields
- [ ] Define insufficient funding, silence, cancellation, revisions, refund and resolver absence

**Boundary:** Do not add money-moving behavior before the escrow feasibility gate.

**Validation / PR evidence:** Table-driven model examples cover permitted and forbidden transitions. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-003 — Prototype escrow provider compatibility on testnet

**High · 200 points · draft-not-published**

**Why:** Choose integration based on demonstrated behavior.

**Depends on:** PACT-002

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Exercise deploy/fund/approve/release/refund/dispute with exact deployed versions
- [ ] Record role mapping, fees, G/C account support, missing semantics and go/no-go

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Attach transaction hashes and compare balances; fail the gate for unmet critical requirements. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-004 — Produce the funds and authority threat model

**High · 200 points · draft-not-published**

**Why:** Identify who can move money or alter accepted obligations.

**Depends on:** PACT-002, PACT-003

**Starting points:** SECURITY.md; contracts/registry/src/reentrancy.rs; .github/workflows/security-audit.yml
**Planned location:** docs/security/ (proposed)

**Scope and acceptance:**

- [ ] Model owner/admin/resolver/provider/relayer powers and account compromise
- [ ] Map fund-loss and stuck-fund scenarios to enforceable mitigations

**Boundary:** Do not represent this task as an independent audit or blanket safety certification.

**Validation / PR evidence:** Independent reviewer walks through unauthorized release and unavailable-service scenarios. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-005 — Define verifiable completion and reputation semantics

**Medium · 150 points · draft-not-published**

**Why:** Keep paid receipts separate from subjective quality claims.

**Depends on:** PACT-002

**Starting points:** contracts/registry/src/reputation.rs; contracts/registry/src/trust_score.rs; backend/src/reputation; zk/src/score.ts
**Planned location:** backend/src/reputation/paid-history/ (proposed)

**Scope and acceptance:**

- [ ] Specify paid/refunded/disputed/late categories and qualifying completed pacts
- [ ] Define minimum history, repeated-counterparty treatment and private/public boundaries

**Boundary:** No credit rating, human-identity guarantee, or equivalence between legacy and paid history.

**Validation / PR evidence:** Worked examples cover cancellations, split resolution and self-dealing. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-006 — Design account authentication and recovery boundaries

**High · 200 points · draft-not-published**

**Why:** Prevent a wallet connection being treated as proof of login.

**Depends on:** PACT-003, PACT-004

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Specify G-account and C-account session proofs, replay controls and wallet linking
- [ ] Document passkey recovery and provider compatibility gate

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Review login replay, domain confusion and lost-device scenarios. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-007 — Design the buyer and seller mobile flows

**Medium · 150 points · draft-not-published**

**Why:** Give contributors one complete reference flow.

**Depends on:** PACT-001, PACT-002

**Starting points:** frontend/src/App.tsx; frontend/src/index.css; frontend/src/App.css
**Planned location:** docs/design/ (proposed)

**Scope and acceptance:**

- [ ] Provide linked screens for create/accept/fund/submit/approve/refund/dispute
- [ ] Include pending, expired, rejected, unavailable and keyboard states

**Boundary:** Use approved pact terminology and distinguish work progress from funds status.

**Validation / PR evidence:** Walk both roles through the prototype and record unresolved UX decisions. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-008 — Define operational dispute policy and launch jurisdiction

**Medium · 150 points · draft-not-published**

**Why:** Give users an accountable process when delivery is contested.

**Depends on:** PACT-002, PACT-004

**Starting points:** docs/planning/payment-pacts/architecture.md
**Planned location:** docs/product/ (proposed)

**Scope and acceptance:**

- [ ] Specify resolver selection, fees, response targets, evidence access and failure fallback
- [ ] Document qualified review needed for launch geography and user terms

**Boundary:** Exclude unrelated audiences, lending and marketplace discovery.

**Validation / PR evidence:** Maintainer signs policy; unresolved money-release questions block real funds. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-009 — Publish API and event compatibility contracts

**Medium · 150 points · draft-not-published**

**Why:** Allow backend and frontend teams to work against stable examples.

**Depends on:** PACT-002, PACT-005, PACT-006

**Starting points:** frontend/src/lib/api.ts; backend/src/schemas/commitment.ts; contracts/registry/src/lib.rs
**Planned location:** packages/domain/ (proposed)

**Scope and acceptance:**

- [ ] Version pact DTOs, event envelopes, errors and string-valued IDs/amounts
- [ ] Include examples for every lifecycle state and cursor response

**Boundary:** Do not add money-moving behavior before the escrow feasibility gate.

**Validation / PR evidence:** Consumers review fixtures before implementation assignments. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-010 — Publish a contributor setup and ownership map

**Small · 100 points · draft-not-published**

**Why:** Make Wave work reproducible and reviewable.

**Depends on:** PACT-009

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Document local commands, required tools and module reviewers
- [ ] Link setup failures and where to get fixture accounts without sharing secrets

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** A fresh contributor follows the instructions and records blockers. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-011 — Publish asset and network configuration policy

**Small · 100 points · draft-not-published**

**Why:** Prevent similarly named tokens or testnet values being accepted as production assets.

**Depends on:** PACT-003

**Starting points:** package.json; contracts/Cargo.toml; docker-compose.yml; .github/workflows/ci.yml
**Planned location:** config/networks/ (proposed)

**Scope and acceptance:**

- [ ] Specify canonical issuer/contract sources and separate testnet/mainnet manifests
- [ ] Define address verification and change approval procedure

**Boundary:** Do not expose secrets or silently change production asset identity.

**Validation / PR evidence:** Review swapped issuer/network examples. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-012 — Reconcile current GitHub issues and Wave activation policy

**Small · 100 points · draft-not-published**

**Why:** Retain approved existing work and avoid duplicate reward tasks.

**Depends on:** No code dependency; requires approval of this roadmap before assignment.

**Starting points:** docs/planning/payment-pacts/existing-issues.json; CONTRIBUTING.md
**Planned location:** GitHub metadata changes only after user approval

**Scope and acceptance:**

- [ ] Map #349 to the retained backlog slot and eight issues to proposed superseding work
- [ ] Confirm actual Drips points, assignments and linked PRs before any approved closure

**Boundary:** No issue creation, closure or Wave activation during this planning task.

**Validation / PR evidence:** Check the live dashboard and record the final mapping; no duplicate Wave allocation. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

## Phase 1: Shared foundations and compatibility

Exit gate: Reproducible development, exact types, consistent errors and authorization harness.

### PACT-013 — Define shared amount and identifier primitives

**High · 200 points · draft-not-published**

**Why:** Remove unsafe number conversion from the payment boundary.

**Depends on:** PACT-009, PACT-011

**Starting points:** frontend/src/lib/api.ts; backend/src/routes/commitments.ts; sdk/js/src/types.ts
**Planned location:** packages/domain/ (proposed)

**Scope and acceptance:**

- [ ] Represent on-chain IDs and token base units as decimal strings at API boundaries
- [ ] Reject fractional base units, overflow, malformed values and unsupported decimals

**Boundary:** No floating-point money arithmetic or lossy on-chain ID conversion.

**Validation / PR evidence:** Boundary vectors include values above Number.MAX_SAFE_INTEGER. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-014 — Generate typed clients from the chosen contract ABI

**Medium · 150 points · draft-not-published**

**Why:** Prevent hand-written argument drift in transaction calls.

**Depends on:** PACT-003, PACT-009

**Starting points:** sdk/js/src; packages/cli/src
**Planned location:** sdk/js/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Pin ABI/spec and generate checked bindings for provider and Pactum adapters
- [ ] Verify caller arguments and enum encoding against actual contracts

**Boundary:** Keep legacy calls explicit and never request user secrets for read-only methods.

**Validation / PR evidence:** Round-trip fixture calls match current Wasm specs. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-015 — Implement versioned pact lifecycle types

**Medium · 150 points · draft-not-published**

**Why:** Share one payment state vocabulary across packages.

**Depends on:** PACT-002, PACT-009, PACT-013

**Starting points:** frontend/src/lib/api.ts; backend/src/routes/commitments.ts; sdk/js/src/types.ts
**Planned location:** packages/domain/ (proposed)

**Scope and acceptance:**

- [ ] Model payment state independently of work status and legacy reputation
- [ ] Expose exhaustive transition/error fixtures without authorizing actions in the browser

**Boundary:** No floating-point money arithmetic or lossy on-chain ID conversion.

**Validation / PR evidence:** Type and fixture checks reject impossible combinations. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-016 — Isolate experimental features from payment startup

**Medium · 150 points · draft-not-published**

**Why:** Keep unrelated mesh/rollup/bridge experiments out of the payment critical path.

**Depends on:** PACT-004

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Make experimental entrypoints explicit and disabled in production defaults
- [ ] Verify the payment shell starts without those workers and dependencies

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Compare startup/network activity with flags on and off. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-017 — Consolidate host and remote payment libraries

**High · 200 points · draft-not-published**

**Why:** Stop wallet and ABI fixes drifting across three bundles.

**Depends on:** PACT-014, PACT-015

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Create a shared package for payment types, adapters and errors
- [ ] Preserve single wallet/session/query ownership with a documented migration boundary

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Build all consuming apps and demonstrate one runtime session. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-018 — Implement validated environment manifests

**Medium · 150 points · draft-not-published**

**Why:** Fail early when contract and network settings disagree.

**Depends on:** PACT-011

**Starting points:** package.json; contracts/Cargo.toml; docker-compose.yml; .github/workflows/ci.yml
**Planned location:** config/networks/ (proposed)

**Scope and acceptance:**

- [ ] Validate API/RPC/asset/provider identifiers at startup
- [ ] Provide redacted diagnostics and explicit testnet/mainnet modes

**Boundary:** Do not expose secrets or silently change production asset identity.

**Validation / PR evidence:** Wrong-network and missing-variable fixtures fail closed. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-019 — Make dependency installation reproducible

**Medium · 150 points · draft-not-published**

**Why:** Provide one documented workspace installation strategy.

**Depends on:** PACT-017

**Starting points:** package.json; contracts/Cargo.toml; docker-compose.yml; .github/workflows/ci.yml
**Planned location:** config/networks/ (proposed)

**Scope and acceptance:**

- [ ] Resolve host/remotes workspace and lockfile inconsistencies
- [ ] Pin supported toolchain versions and remove fallback installs from required CI

**Boundary:** Do not expose secrets or silently change production asset identity.

**Validation / PR evidence:** Clean installs and builds use the same dependency graph. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-020 — Establish an additive payment-schema migration baseline

**Medium · 150 points · draft-not-published**

**Why:** Introduce new payment tables without changing historical migrations.

**Depends on:** PACT-009, PACT-013

**Starting points:** backend/src/db/migrations; backend/src/db/migrate.ts
**Planned location:** new forward-only migration files

**Scope and acceptance:**

- [ ] Design forward-only migration boundaries and legacy-read compatibility
- [ ] Prove rollback/recovery strategy with realistic prior schema snapshots

**Boundary:** Do not edit previously applied migrations or use numeric types that lose token precision.

**Validation / PR evidence:** Dry-run and restore rehearsal preserve existing commitment data. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-021 — Unify application errors and correlation IDs

**Medium · 150 points · draft-not-published**

**Why:** Make failures understandable without exposing secrets.

**Depends on:** PACT-009

**Starting points:** backend/src/index.ts; backend/src/middleware; backend/src/logger; backend/src/ws
**Planned location:** backend/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Map domain errors to stable API codes and safe UI messages
- [ ] Propagate correlation IDs across API, jobs and transaction attempts

**Boundary:** No backend signing as an end user and no plaintext evidence in telemetry.

**Validation / PR evidence:** Verify redaction for signing/auth/evidence failures. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-022 — Implement shared status badges and money formatting

**Small · 100 points · draft-not-published**

**Why:** Present amounts and states consistently.

**Depends on:** PACT-013, PACT-015

**Starting points:** frontend/src/App.tsx; frontend/src/index.css; frontend/src/App.css
**Planned location:** docs/design/ (proposed)

**Scope and acceptance:**

- [ ] Distinguish reserved/released/refunded/pending in text and icons
- [ ] Format amounts without precision loss or color-only meaning

**Boundary:** Use approved pact terminology and distinguish work progress from funds status.

**Validation / PR evidence:** Visual and formatting examples cover zero, large and fractional amounts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-023 — Create isolated deterministic testnet fixtures

**Medium · 150 points · draft-not-published**

**Why:** Give contributors repeatable accounts and agreement examples.

**Depends on:** PACT-014, PACT-018

**Starting points:** contracts/registry/src/test.rs; backend/src/indexer/listener.test.ts; frontend/tests; zk/test
**Planned location:** tests/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Generate buyer/seller/resolver roles and pacts in each supported state
- [ ] Keep keys test-only and fixture IDs network-qualified

**Boundary:** Feature issues include their own tests; this task addresses the named cross-component or adversarial gap.

**Validation / PR evidence:** Two fixture runs do not overwrite unrelated data. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-024 — Repair local service health and readiness wiring

**Medium · 150 points · draft-not-published**

**Why:** Make the documented local stack start predictably.

**Depends on:** PACT-018, PACT-020

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Define API readiness and worker dependencies used by Compose
- [ ] Avoid treating failed Redis initialization as successful readiness

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Cold-start and dependency-failure smoke runs report useful states. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-025 — Add privacy-safe structured logging

**Small · 100 points · draft-not-published**

**Why:** Make debugging possible without exposing private agreements.

**Depends on:** PACT-004, PACT-021

**Starting points:** backend/src/index.ts; backend/src/middleware; backend/src/logger; backend/src/ws
**Planned location:** backend/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Redact evidence URLs, tokens, plaintext terms and signing material
- [ ] Record operation IDs and state changes suitable for support

**Boundary:** No backend signing as an end user and no plaintext evidence in telemetry.

**Validation / PR evidence:** Seed sensitive markers and verify they never reach logs. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-026 — Create the payment contributor PR template

**Small · 100 points · draft-not-published**

**Why:** Make reviewers see behavior and validation evidence quickly.

**Depends on:** PACT-010, PACT-012

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Require issue link, screenshots or transaction evidence as appropriate
- [ ] Ask for migrations/security assumptions only when relevant

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** Apply the template to representative frontend/backend/contract drafts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-027 — Freeze the public API compatibility policy

**Small · 100 points · draft-not-published**

**Why:** Prevent contributors silently changing existing clients.

**Depends on:** PACT-009, PACT-015

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Document versioning, legacy read support and deprecation notices
- [ ] List exact payment endpoints and status mapping examples

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** Review old SDK and new client examples side by side. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-028 — Add contract authorization regression harness

**High · 200 points · draft-not-published**

**Why:** Exercise real authorization instead of relying only on mocked auth.

**Depends on:** PACT-004, PACT-014, PACT-023

**Starting points:** contracts/registry/src/test.rs; backend/src/indexer/listener.test.ts; frontend/tests; zk/test
**Planned location:** tests/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Build reusable adversarial buyer/seller/resolver and account-contract fixtures
- [ ] Cover missing signatures, replay and malicious cross-contract callbacks

**Boundary:** Feature issues include their own tests; this task addresses the named cross-component or adversarial gap.

**Validation / PR evidence:** Show a deliberately invalid authorization fails in the harness. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

## Phase 2: Escrow integration and registry binding

Exit gate: Funding, approval, refund and disputes verified against pinned artifacts with conserved funds.

### PACT-029 — Implement the escrow provider adapter boundary

**High · 200 points · draft-not-published**

**Why:** Expose one tested settlement interface to Pactum.

**Depends on:** PACT-003, PACT-014, PACT-015

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Map provider deploy/read/fund/approve/release/refund/dispute capabilities
- [ ] Return explicit unsupported behavior rather than emulate authority in the API

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Conformance tests use pinned provider artifacts or documented testnet evidence. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-030 — Validate unsigned provider transactions before signing

**High · 200 points · draft-not-published**

**Why:** Stop a compromised provider response changing payment intent.

**Depends on:** PACT-029, PACT-011

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Decode and compare operation, recipient, asset, amount, fees and network
- [ ] Reject extra operations or unexpected authorization contexts

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Adversarial XDR fixtures cannot pass the signing boundary. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-031 — Bind accepted terms to a unique escrow

**High · 200 points · draft-not-published**

**Why:** Prevent unrelated escrows being presented as a funded pact.

**Depends on:** PACT-029, PACT-015, PACT-028

**Starting points:** contracts/registry/src/lib.rs; contracts/registry/src/events.rs; contracts/registry/src/upgrade.rs
**Planned location:** contracts/pact_bridge/ (proposed, non-custodial binding/finalization adapter)

**Scope and acceptance:**

- [ ] Bind network, escrow address, parties, asset, amount, terms digest and provider version
- [ ] Reject duplicate bindings and mutable/unknown contract implementations

**Boundary:** Do not route seller self-attestations into verified paid outcomes or hold custody funds in the registry.

**Validation / PR evidence:** Cross-contract tests reject forged addresses and post-binding semantic changes. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-032 — Implement exact-amount funding commands

**Medium · 150 points · draft-not-published**

**Why:** Reserve the amount agreed by the parties.

**Depends on:** PACT-030, PACT-031

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Require accepted terms and validate actual credited balance
- [ ] Handle repeat submission without creating a second deposit

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Test duplicate intent, insufficient balance, wrong asset and already-funded cases. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-033 — Reconcile unsolicited and partial escrow deposits

**High · 200 points · draft-not-published**

**Why:** Keep externally sent funds from creating false completion or stuck balances.

**Depends on:** PACT-031, PACT-032

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Define treatment of partial/over funding and third-party deposits
- [ ] Expose unsupported cases for recovery without inventing ownership

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Exercise provider-specific extra-deposit scenarios and prove accounting remains correct. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-034 — Submit delivery commitments with immutable versions

**Medium · 150 points · draft-not-published**

**Why:** Bind buyer approval to the exact delivered revision.

**Depends on:** PACT-031

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Record revision and evidence digest under seller authorization
- [ ] Reject delivery before funding or after settlement

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Two revisions cannot share an ambiguous approval target. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-035 — Implement buyer approval and release authorization

**High · 200 points · draft-not-published**

**Why:** Pay only for the revision the buyer approved.

**Depends on:** PACT-032, PACT-034

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Bind approval to terms and delivery version and enforce provider role mapping
- [ ] Ensure a disputed/changed delivery cannot consume old approval

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Exercise concurrent revision and approval transactions. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-036 — Implement idempotent settlement execution

**High · 200 points · draft-not-published**

**Why:** Recover safely when submission or response times out.

**Depends on:** PACT-035

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Persist transaction attempts and inspect canonical status before retry
- [ ] Never mark paid before confirmed transfer and fee accounting

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Crash after submit and recover without a second release. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-037 — Implement mutual cancellation and full-refund flow

**High · 200 points · draft-not-published**

**Why:** Return funds through terms both parties accepted.

**Depends on:** PACT-031, PACT-032

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Bind consent to current state and refund destination
- [ ] Prevent cancellation from racing with approved settlement

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Race tests prove one terminal outcome and conserved funds. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-038 — Freeze releases while a dispute is open

**High · 200 points · draft-not-published**

**Why:** Prevent money moving around an active disagreement.

**Depends on:** PACT-034, PACT-035

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Allow only authorized parties to open the appropriate provider dispute
- [ ] Reject release while disputed even if an old UI still offers approval

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Contract/provider checks cover stale approval and double-dispute cases. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-039 — Implement resolver payout and refund allocation

**High · 200 points · draft-not-published**

**Why:** Execute a disclosed resolution without arbitrary diversion.

**Depends on:** PACT-008, PACT-038

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Enforce resolver identity and allocations only to agreed participants
- [ ] Validate sum of buyer/seller allocations and fixed fees

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Unauthorized destinations, over-allocation and replay are rejected. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-040 — Implement delivery-deadline escalation

**Medium · 150 points · draft-not-published**

**Why:** Handle a seller who never submits work.

**Depends on:** PACT-008, PACT-034, PACT-038

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Derive eligibility from canonical due time and accepted policy
- [ ] Offer the supported refund/dispute path without automatic favorable reputation

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Boundary tests cover just-before/at/after deadline. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-041 — Implement buyer-silence escalation

**Medium · 150 points · draft-not-published**

**Why:** Avoid indefinitely waiting for approval.

**Depends on:** PACT-008, PACT-035, PACT-038

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Expose review expiry and the agreed resolution action
- [ ] Do not convert silence into proof of successful delivery

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Test notification failure and overdue review without unauthorized payout. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-042 — Handle token restrictions and failed recipients

**Medium · 150 points · draft-not-published**

**Why:** Keep issuer or destination failures visible and recoverable.

**Depends on:** PACT-011, PACT-036, PACT-039

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Recognize trustline/authorization/transfer failures from simulation and settlement
- [ ] Preserve funds and require revalidation before retry

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Provider fixtures include restricted asset and unavailable recipient cases. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-043 — Enforce per-pact funds conservation

**High · 200 points · draft-not-published**

**Why:** Prove every release/refund preserves the financial ledger.

**Depends on:** PACT-033, PACT-036, PACT-037, PACT-039

**Starting points:** contracts/registry/src/test.rs; backend/src/indexer/listener.test.ts; frontend/tests; zk/test
**Planned location:** tests/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Assert credited funds equal released plus refunded plus agreed fees plus remaining balance
- [ ] Check bounds and conservation through arbitrary valid action sequences

**Boundary:** Feature issues include their own tests; this task addresses the named cross-component or adversarial gap.

**Validation / PR evidence:** Property tests include adversarial ordering and overflow boundaries. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-044 — Emit and decode settlement lifecycle events

**Medium · 150 points · draft-not-published**

**Why:** Make confirmed state projectable by the backend.

**Depends on:** PACT-031, PACT-036, PACT-039

**Starting points:** contracts/registry/src/lib.rs; contracts/registry/src/events.rs; contracts/registry/src/upgrade.rs
**Planned location:** contracts/pact_bridge/ (proposed, non-custodial binding/finalization adapter)

**Scope and acceptance:**

- [ ] Version events with pact binding, operation identity and amounts
- [ ] Avoid plaintext terms and private evidence in event payloads

**Boundary:** Do not route seller self-attestations into verified paid outcomes or hold custody funds in the registry.

**Validation / PR evidence:** Golden fixtures decode the exact deployed event schema. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-045 — Reject unsupported provider upgrades or code drift

**Medium · 150 points · draft-not-published**

**Why:** Prevent an accepted pact changing authority through a provider upgrade.

**Depends on:** PACT-031

**Starting points:** contracts/registry/src/lib.rs; contracts/registry/src/events.rs; contracts/registry/src/upgrade.rs
**Planned location:** contracts/pact_bridge/ (proposed, non-custodial binding/finalization adapter)

**Scope and acceptance:**

- [ ] Pin and verify implementation identity and upgrade powers
- [ ] Quarantine incompatible new deployments while preserving existing exit procedures

**Boundary:** Do not route seller self-attestations into verified paid outcomes or hold custody funds in the registry.

**Validation / PR evidence:** Simulate version mismatch and demonstrate no blind trust of an address. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-046 — Implement archived-storage restoration handling

**Medium · 150 points · draft-not-published**

**Why:** Keep old pacts readable and actionable.

**Depends on:** PACT-029, PACT-031

**Starting points:** sdk/js/src/client.ts; backend/src/soroban/client.ts
**Planned location:** packages/settlement/ (proposed)

**Scope and acceptance:**

- [ ] Detect restore requirements and expose explicit restore cost/authorization
- [ ] Retry the original action only after restoration succeeds

**Boundary:** Use the selected provider; a new custom custody contract requires a revised plan.

**Validation / PR evidence:** Aged-storage scenarios distinguish missing from archived records. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-047 — Add constrained intake pause and recovery controls

**High · 200 points · draft-not-published**

**Why:** Stop new risk without granting arbitrary seizure powers.

**Depends on:** PACT-004, PACT-031, PACT-045

**Starting points:** contracts/registry/src/lib.rs; contracts/registry/src/events.rs; contracts/registry/src/upgrade.rs
**Planned location:** contracts/pact_bridge/ (proposed, non-custodial binding/finalization adapter)

**Scope and acceptance:**

- [ ] Define separate pause permissions for intake and money-exit paths
- [ ] Document upgrade and recovery authority for every deployed component

**Boundary:** Do not route seller self-attestations into verified paid outcomes or hold custody funds in the registry.

**Validation / PR evidence:** Role tests show an operator cannot redirect existing funds. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-048 — Finalize paid outcomes in the registry from settlement evidence

**High · 200 points · draft-not-published**

**Why:** Make payment-backed reputation distinguishable from manual attestations.

**Depends on:** PACT-005, PACT-031, PACT-036, PACT-039, PACT-044

**Starting points:** contracts/registry/src/lib.rs; contracts/registry/src/events.rs; contracts/registry/src/upgrade.rs
**Planned location:** contracts/pact_bridge/ (proposed, non-custodial binding/finalization adapter)

**Scope and acceptance:**

- [ ] Allow only verified bound escrow settlement to finalize paid records
- [ ] Prevent seller self-attestation from creating paid-completion history

**Boundary:** Do not route seller self-attestations into verified paid outcomes or hold custody funds in the registry.

**Validation / PR evidence:** Forgery, replay and legacy-attestation tests cannot add paid counts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-049 — Add an escrow-state diagnosis CLI command

**Small · 100 points · draft-not-published**

**Why:** Help maintainers investigate a stuck pact without mutating it.

**Depends on:** PACT-029, PACT-044

**Starting points:** sdk/js/src; packages/cli/src
**Planned location:** sdk/js/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Print redacted canonical state, expected roles and pending transaction reference
- [ ] Require network and pact/escrow identity and show unsupported versions

**Boundary:** Keep legacy calls explicit and never request user secrets for read-only methods.

**Validation / PR evidence:** Read-only testnet examples include disputed and partially funded escrows. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-050 — Publish the settlement failure and recovery matrix

**Small · 100 points · draft-not-published**

**Why:** Make recovery actions discoverable for support and contributors.

**Depends on:** PACT-033, PACT-040, PACT-041, PACT-042, PACT-046

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Map each supported failure to actor, safe action and expected effect
- [ ] Explicitly identify cases requiring provider/resolver intervention

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** A reviewer can diagnose five supplied failed-transaction fixtures. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-051 — Verify authorization and conservation against deployed artifacts

**Medium · 150 points · draft-not-published**

**Why:** Check assumptions against real contract bytecode before app integration.

**Depends on:** PACT-028, PACT-043, PACT-045, PACT-047, PACT-048

**Starting points:** contracts/registry/src/test.rs; backend/src/indexer/listener.test.ts; frontend/tests; zk/test
**Planned location:** tests/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Run pinned testnet or local-host provider artifact scenarios for every role
- [ ] Record artifact hashes and all state-transition evidence

**Boundary:** Feature issues include their own tests; this task addresses the named cross-component or adversarial gap.

**Validation / PR evidence:** Reviewer can reproduce the report; mocked-only coverage cannot pass. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-052 — Publish pinned deployment and ABI manifests

**Medium · 150 points · draft-not-published**

**Why:** Make app deployments select reviewed contracts consistently.

**Depends on:** PACT-045, PACT-051

**Starting points:** package.json; contracts/Cargo.toml; docker-compose.yml; .github/workflows/ci.yml
**Planned location:** config/networks/ (proposed)

**Scope and acceptance:**

- [ ] Record contract IDs, code hashes, ABI versions and network for each environment
- [ ] Exclude mainnet IDs until artifact review is signed off

**Boundary:** Do not expose secrets or silently change production asset identity.

**Validation / PR evidence:** Generated client checks detect manifest/ABI drift. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

## Phase 3: Wallets, authentication and transaction UX

Exit gate: Tested wallet matrix, secure sessions, transaction previews, resumable attempts and scoped fees.

### PACT-053 — Introduce a unified wallet capability adapter

**Medium · 150 points · draft-not-published**

**Why:** Support existing wallets through one explicit capability boundary.

**Depends on:** PACT-006, PACT-014, PACT-017

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Integrate selected Wallets Kit version and preserve working providers where supported
- [ ] Expose transaction/auth/message capability flags and unsupported fallbacks

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** A wallet matrix covers connect, cancel, disconnect and account change. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-054 — Implement classic-wallet challenge authentication

**High · 200 points · draft-not-published**

**Why:** Authenticate protected API access independently of wallet connection.

**Depends on:** PACT-006, PACT-018, PACT-021

**Starting points:** frontend/src/context/WalletContext.tsx; backend/src/middleware; backend/src/routes/commitments.ts
**Planned location:** backend/src/auth/ (proposed)

**Scope and acceptance:**

- [ ] Validate signed G-account challenges with domain/network/expiry and single-use nonce
- [ ] Handle account thresholds and reject a merely supplied address as login

**Boundary:** Wallet connection alone is not an API session; protect private reads as well as writes.

**Validation / PR evidence:** Replay, wrong domain, wrong account and expired challenges fail. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-055 — Implement contract-account session verification

**High · 200 points · draft-not-published**

**Why:** Allow smart accounts to prove control without pretending they use Ed25519 keys.

**Depends on:** PACT-006, PACT-054

**Starting points:** frontend/src/context/WalletContext.tsx; backend/src/middleware; backend/src/routes/commitments.ts
**Planned location:** backend/src/auth/ (proposed)

**Scope and acceptance:**

- [ ] Verify C-account auth under the selected supported authentication standard
- [ ] Bind nonce/domain/network and constrain verification resource costs

**Boundary:** Wallet connection alone is not an API session; protect private reads as well as writes.

**Validation / PR evidence:** Real custom-account fixtures include valid and malicious auth behavior. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-056 — Integrate passkey smart-account onboarding on testnet

**High · 200 points · draft-not-published**

**Why:** Offer extension-free onboarding only where supported end to end.

**Depends on:** PACT-003, PACT-006, PACT-053, PACT-055

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Pin account/SDK versions and demonstrate funding and settlement compatibility
- [ ] Gate unsupported providers/devices without silently switching identity

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Complete a testnet pact using a real passkey on supported devices. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-057 — Implement passkey recovery and second-device enrollment

**High · 200 points · draft-not-published**

**Why:** Prevent a single lost credential permanently stranding users.

**Depends on:** PACT-056

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Offer reviewed enrollment/recovery flow with visible authority changes
- [ ] Prove revoked credentials cannot authorize subsequent protected actions

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Lost-device and cross-device recovery rehearsal preserves account identity. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-058 — Build a bounded transaction explanation model

**Medium · 150 points · draft-not-published**

**Why:** Show users what a pact action actually asks them to authorize.

**Depends on:** PACT-014, PACT-030

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Decode expected contract calls, fee-bumps, asset/amount/recipient and signer roles
- [ ] Preserve unsupported-operation uncertainty and reject oversized input

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Adversarial envelopes cannot crash or mislabel the preview; reuse #300/#352 concepts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-059 — Retain existing #349 transaction warnings and sources

**High · 200 points · retain-and-amend-after-approval**

**Why:** Keep transparent network, expiry, memo and issuer warnings in payment reviews.

**Depends on:** PACT-011, PACT-058

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Preserve #349 warning IDs, severity, source and uncertainty requirements
- [ ] Replace obsolete dependencies on #300/#348 with the new decoder and renderable warning component

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Fixtures render each warning; unknown issuers are never described as safe. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

**Existing issue:** https://github.com/LynxXProtocol/Pactum/issues/349. Retain and amend dependencies after approval. Do not create a duplicate. Reserve 200 points pending actual Drips reconciliation.

### PACT-060 — Implement transaction attempt lifecycle and resume

**Medium · 150 points · draft-not-published**

**Why:** Let users recover after closing a tab during submission.

**Depends on:** PACT-053, PACT-058, PACT-036

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Track preparation/signing/submission/confirmed/failed/unknown states by intent ID
- [ ] Resume canonical status checks without requesting a second payment automatically

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Reload and RPC timeout scenarios do not report false success. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-061 — Implement asset balance and recipient-readiness checks

**Medium · 150 points · draft-not-published**

**Why:** Explain funding and receiving requirements before signing.

**Depends on:** PACT-011, PACT-053

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Validate selected issuer/contract, balance, reserve and applicable trustline needs
- [ ] Distinguish G and C account behavior and provide explicit corrective actions

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Test insufficient balance, missing trustline and wrong-network cases. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-062 — Add scoped fee sponsorship submission

**Medium · 150 points · draft-not-published**

**Why:** Make fees less disruptive without exposing a sponsor key.

**Depends on:** PACT-004, PACT-030, PACT-060

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Restrict sponsored operations, fee ceilings and per-user quotas server-side
- [ ] Verify signed intent and expiry before sponsorship

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Abuse fixtures cannot submit arbitrary transactions or drain sponsor balance. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-063 — Handle sequence contention and expired simulation

**Medium · 150 points · draft-not-published**

**Why:** Keep parallel actions from producing unsafe retries.

**Depends on:** PACT-060, PACT-062

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Serialize or reconcile source-account submissions and refresh expired simulation
- [ ] Require new approval whenever the rebuilt economic intent changes

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Parallel-tab and expired-auth cases preserve intent and fees. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-064 — Synchronize wallet changes with session state

**Medium · 150 points · draft-not-published**

**Why:** Prevent one account seeing or acting through another account's session.

**Depends on:** PACT-053, PACT-054, PACT-055

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Invalidate private queries and authorization when address/network changes
- [ ] Keep remotes synchronized through host-owned state

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Switch-account tests show no cached private-data leakage. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-065 — Integrate hardware and mobile signing fallbacks

**Medium · 150 points · draft-not-published**

**Why:** Make supported wallet paths usable outside a desktop extension.

**Depends on:** PACT-053, PACT-058, PACT-060

**Starting points:** frontend/src/lib/wallet.ts; frontend/src/context/WalletContext.tsx; frontend/src/lib/sorobanTxHelpers.ts
**Planned location:** packages/wallet/ (proposed)

**Scope and acceptance:**

- [ ] Document and implement tested capability-specific flows
- [ ] Explain unsupported auth/message methods without dead ends

**Boundary:** Exclude building a new generic wallet; do not store private keys in API requests.

**Validation / PR evidence:** Record real-device or clearly labeled emulator coverage and signing cancellations. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-066 — Add funding prerequisite guidance

**Small · 100 points · draft-not-published**

**Why:** Help new users reach the funding step.

**Depends on:** PACT-061

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Explain supported Stellar asset, recipient readiness and testnet funding
- [ ] Keep fiat cash-out claims out unless an actual supported integration exists

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** First-time-user walkthrough completes setup with no secret-key entry. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-067 — Build transaction explorer links with network safety

**Small · 100 points · draft-not-published**

**Why:** Let users inspect the correct on-chain receipt.

**Depends on:** PACT-018, PACT-060

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Generate explorer links from trusted network manifests and validated hashes
- [ ] Display pending/unknown state without a fabricated transaction link

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Network and malformed-hash fixtures produce correct output. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-068 — Publish the wallet support and recovery matrix

**Small · 100 points · draft-not-published**

**Why:** Set accurate expectations for every offered login method.

**Depends on:** PACT-053, PACT-057, PACT-065

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] List tested device/provider capabilities and recovery limitations
- [ ] Include last verified versions and accountable maintainer

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** Compare published matrix to recorded compatibility evidence. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

## Phase 4: API, evidence, indexing and jobs

Exit gate: Private versioned agreements, canonical state projections, reliable jobs and evidence permissions.

### PACT-069 — Implement the payment-domain relational schema

**Medium · 150 points · draft-not-published**

**Why:** Persist accepted agreements and attempts without mixing legacy counters.

**Depends on:** PACT-015, PACT-020

**Starting points:** backend/src/db/migrations; backend/src/db/migrate.ts
**Planned location:** new forward-only migration files

**Scope and acceptance:**

- [ ] Add parties, versions, escrow bindings, delivery revisions, attempts and audit references
- [ ] Use exact amounts/string IDs with uniqueness and ownership constraints

**Boundary:** Do not edit previously applied migrations or use numeric types that lose token precision.

**Validation / PR evidence:** Upgrade a legacy DB snapshot and verify constraints under duplicate inserts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-070 — Implement authenticated object-level authorization

**High · 200 points · draft-not-published**

**Why:** Protect private pact records from unrelated wallets.

**Depends on:** PACT-054, PACT-055, PACT-069

**Starting points:** frontend/src/context/WalletContext.tsx; backend/src/middleware; backend/src/routes/commitments.ts
**Planned location:** backend/src/auth/ (proposed)

**Scope and acceptance:**

- [ ] Enforce buyer/seller/resolver access on every read and mutation
- [ ] Bind role changes and account linking to verified control

**Boundary:** Wallet connection alone is not an API session; protect private reads as well as writes.

**Validation / PR evidence:** Cross-user ID enumeration cannot read terms or mutate pacts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-071 — Implement versioned draft and invitation APIs

**High · 200 points · draft-not-published**

**Why:** Let sellers share agreements without exposing editable accepted terms.

**Depends on:** PACT-069, PACT-070

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Support drafts and high-entropy revocable invitations with expiry
- [ ] Freeze accepted versions and reject stale concurrent edits

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Concurrent accept/edit scenarios bind exactly one terms version. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-072 — Implement transaction intent and idempotency storage

**High · 200 points · draft-not-published**

**Why:** Make retries safe across network and process failures.

**Depends on:** PACT-069, PACT-030

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Scope intent keys by actor/pact/action and validate request fingerprints
- [ ] Persist unsigned intent and canonical transaction outcome separately

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Duplicate requests and restart after submission cannot duplicate economic actions. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-073 — Project confirmed escrow events into pact state

**Medium · 150 points · draft-not-published**

**Why:** Serve payment status derived from canonical events.

**Depends on:** PACT-044, PACT-048, PACT-069

**Starting points:** backend/src/indexer; backend/src/workers/indexer.ts; backend/src/cache
**Planned location:** backend/src/indexer/payments/ (proposed)

**Scope and acceptance:**

- [ ] Decode versioned approved provider and registry events with unique identities
- [ ] Update projection and checkpoint transactionally

**Boundary:** Provider callbacks are hints; confirmed chain events/state decide settlement.

**Validation / PR evidence:** Replay and crash between event writes/checkpoints yield identical state. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-074 — Reconcile missing events and contradictory state

**High · 200 points · draft-not-published**

**Why:** Recover when RPC retention or provider downtime hides history.

**Depends on:** PACT-073, PACT-029

**Starting points:** backend/src/indexer; backend/src/workers/indexer.ts; backend/src/cache
**Planned location:** backend/src/indexer/payments/ (proposed)

**Scope and acceptance:**

- [ ] Compare projection with canonical escrow state and record discrepancies
- [ ] Backfill from configured archival sources or explicitly mark unverifiable gaps

**Boundary:** Provider callbacks are hints; confirmed chain events/state decide settlement.

**Validation / PR evidence:** Simulated event loss does not invent completion or erase money history. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-075 — Implement private evidence upload and access controls

**High · 200 points · draft-not-published**

**Why:** Allow delivery and dispute evidence without public exposure.

**Depends on:** PACT-004, PACT-008, PACT-070

**Starting points:** backend/src/routes/commitments.ts; frontend/src/lib/crypto.ts; backend/src/db/migrations/007_encrypted_payloads.sql
**Planned location:** backend/src/evidence/ (proposed)

**Scope and acceptance:**

- [ ] Use encrypted storage, bounded uploads, safe content handling and short-lived authorized reads
- [ ] Bind evidence ownership/version and restrict resolver access to active disputes

**Boundary:** Do not claim chain amounts/participants become private because attachments are encrypted.

**Validation / PR evidence:** Cross-tenant access, malicious files and expired links are rejected. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-076 — Implement a durable transactional job outbox

**High · 200 points · draft-not-published**

**Why:** Keep notifications and reconciliation reliable after writes.

**Depends on:** PACT-069, PACT-072

**Starting points:** backend/src/workers; backend/src/db/dlq.ts
**Planned location:** backend/src/jobs/outbox/ (proposed)

**Scope and acceptance:**

- [ ] Commit outbox records with state changes and use lease/dedup semantics
- [ ] Support retry/backoff/dead-letter inspection without repeating settlement

**Boundary:** Keep settlement idempotent; reminder delivery is never a prerequisite for preserving funds.

**Validation / PR evidence:** Crash and two-worker tests prove delivery semantics and idempotent handlers. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-077 — Implement paginated pact inbox queries

**Medium · 150 points · draft-not-published**

**Why:** Show each user their active and historical agreements.

**Depends on:** PACT-069, PACT-070, PACT-073

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Filter by role/payment/work status with stable cursor pagination
- [ ] Expose as-of ledger and data freshness

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Concurrent inserts do not duplicate or skip already-returned items unexpectedly. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-078 — Implement immutable terms hashing and version comparison

**Medium · 150 points · draft-not-published**

**Why:** Make both parties agree to the same document.

**Depends on:** PACT-071, PACT-013

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Canonicalize supported terms schema with domain/version separation
- [ ] Reject changed amount, party or deadline after acceptance

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Shared frontend/backend vectors produce the same digest. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-079 — Implement delivery and revision API commands

**Medium · 150 points · draft-not-published**

**Why:** Connect uploaded evidence to the submitted work revision.

**Depends on:** PACT-075, PACT-078, PACT-034

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Require seller role and funded active pact; retain prior revision references
- [ ] Reject stale revision commands with a clear conflict response

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Unauthorized and duplicate delivery requests are covered. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-080 — Implement approval and cancellation command APIs

**Medium · 150 points · draft-not-published**

**Why:** Translate approved user actions into validated signing requests.

**Depends on:** PACT-072, PACT-035, PACT-037, PACT-079

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Bind commands to current terms/revision and authorized actor
- [ ] Return an intent for client signature rather than signing as the user

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Stale-state and wrong-role requests cannot create usable intents. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-081 — Implement dispute evidence and resolver command APIs

**Medium · 150 points · draft-not-published**

**Why:** Support a complete disagreement workflow.

**Depends on:** PACT-008, PACT-038, PACT-039, PACT-070, PACT-075

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Provide participant evidence submission and resolver allocation commands
- [ ] Keep decision rationale append-only and restrict participant data

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Unrelated users cannot read case evidence or initiate resolutions. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-082 — Build versioned payment receipt responses

**Medium · 150 points · draft-not-published**

**Why:** Let both parties obtain an accurate settlement record.

**Depends on:** PACT-073, PACT-078

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Include terms digest, roles, amounts/fees, network and transaction references
- [ ] Label refunded/partially resolved cases accurately and omit private evidence

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Receipt totals reconcile to canonical transfers. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-083 — Implement action-specific distributed rate limits

**Medium · 150 points · draft-not-published**

**Why:** Protect invitations, uploads and sponsorship from abuse.

**Depends on:** PACT-070, PACT-076

**Starting points:** backend/src/index.ts; backend/src/middleware; backend/src/logger; backend/src/ws
**Planned location:** backend/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Rate-limit by validated actor and appropriate network source
- [ ] Return retry guidance and define degraded behavior when cache is unavailable

**Boundary:** No backend signing as an end user and no plaintext evidence in telemetry.

**Validation / PR evidence:** Load and cache-outage checks do not create an unbounded sponsor path. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-084 — Implement consented deadline reminders

**Medium · 150 points · draft-not-published**

**Why:** Bring users back when work or review needs attention.

**Depends on:** PACT-008, PACT-076, PACT-077

**Starting points:** backend/src/workers; backend/src/db/dlq.ts
**Planned location:** backend/src/jobs/outbox/ (proposed)

**Scope and acceptance:**

- [ ] Schedule deduplicated reminders from accepted deadline/version
- [ ] Cancel obsolete reminders after settlement, revisions or opt-out

**Boundary:** Keep settlement idempotent; reminder delivery is never a prerequisite for preserving funds.

**Validation / PR evidence:** Clock-boundary and restart fixtures produce no stale reminders. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-085 — Implement authenticated status subscriptions

**Medium · 150 points · draft-not-published**

**Why:** Refresh pact pages without exposing other users' activity.

**Depends on:** PACT-070, PACT-073, PACT-076

**Starting points:** backend/src/index.ts; backend/src/middleware; backend/src/logger; backend/src/ws
**Planned location:** backend/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Authorize subscription membership and reconnect from last observed position
- [ ] Limit clients and report stale/reconnecting status

**Boundary:** No backend signing as an end user and no plaintext evidence in telemetry.

**Validation / PR evidence:** Cross-user subscriptions and reconnect gaps are tested. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-086 — Implement webhook signing and delivery retries

**Medium · 150 points · draft-not-published**

**Why:** Allow approved integrations to consume pact outcomes reliably.

**Depends on:** PACT-076, PACT-082

**Starting points:** backend/src/workers; backend/src/db/dlq.ts
**Planned location:** backend/src/jobs/outbox/ (proposed)

**Scope and acceptance:**

- [ ] Sign versioned events and provide replay identifiers with delivery history
- [ ] Validate destinations against SSRF and bound retries

**Boundary:** Keep settlement idempotent; reminder delivery is never a prerequisite for preserving funds.

**Validation / PR evidence:** Signature, duplicate delivery and private-network target tests pass. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-087 — Implement audited dispute-operator case queries

**Medium · 150 points · draft-not-published**

**Why:** Give the resolver only the information needed to act.

**Depends on:** PACT-070, PACT-081

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] List eligible cases with conflict-of-interest checks and access audit events
- [ ] Prevent silent edits to participant terms or prior decisions

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Operator and ordinary-user permission matrix is exercised. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-088 — Remove unverified self-reported reputation certificates

**Medium · 150 points · draft-not-published**

**Why:** Prevent API callers choosing their own certified score.

**Depends on:** PACT-005, PACT-070, PACT-073

**Starting points:** contracts/registry/src/reputation.rs; contracts/registry/src/trust_score.rs; backend/src/reputation; zk/src/score.ts
**Planned location:** backend/src/reputation/paid-history/ (proposed)

**Scope and acceptance:**

- [ ] Disable or replace the route accepting caller-provided trustScore
- [ ] Issue any retained credential only from versioned verified facts and ownership

**Boundary:** No credit rating, human-identity guarantee, or equivalence between legacy and paid history.

**Validation / PR evidence:** A forged score request cannot obtain a trusted certificate. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-089 — Publish generated payment API examples

**Small · 100 points · draft-not-published**

**Why:** Make client integration reproducible.

**Depends on:** PACT-071, PACT-077, PACT-080, PACT-081, PACT-082

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Document real request/response and error examples for both roles
- [ ] Keep authentication and idempotency requirements visible

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** Examples validate against the versioned API contract. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-090 — Add correlation-aware support lookup

**Small · 100 points · draft-not-published**

**Why:** Help users report a failed action without exposing private content.

**Depends on:** PACT-021, PACT-072, PACT-082

**Starting points:** backend/src/index.ts; backend/src/middleware; backend/src/logger; backend/src/ws
**Planned location:** backend/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Provide a safe reference linking an intent to its transaction status
- [ ] Expose sensitive diagnostics only to authorized operators

**Boundary:** No backend signing as an end user and no plaintext evidence in telemetry.

**Validation / PR evidence:** Public support IDs cannot enumerate private pacts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-091 — Implement user notification preferences

**Small · 100 points · draft-not-published**

**Why:** Let users control optional reminders.

**Depends on:** PACT-070, PACT-084

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Persist channel consent, timezone and unsubscribe state
- [ ] Keep required in-app settlement status independent of email delivery

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Opt-out and timezone-change fixtures are deterministic. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-092 — Document and implement private-data retention cleanup

**Small · 100 points · draft-not-published**

**Why:** Delete expired uploads without rewriting public chain history.

**Depends on:** PACT-075, PACT-076, PACT-091

**Starting points:** backend/src/routes/commitments.ts; frontend/src/lib/crypto.ts; backend/src/db/migrations/007_encrypted_payloads.sql
**Planned location:** backend/src/evidence/ (proposed)

**Scope and acceptance:**

- [ ] Apply approved retention periods and cancel access URLs after deletion
- [ ] Preserve minimum audit references and disclose on-chain permanence

**Boundary:** Do not claim chain amounts/participants become private because attachments are encrypted.

**Validation / PR evidence:** Retention fixture deletes only eligible private objects. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

## Phase 5: Complete buyer, seller and resolver UI

Exit gate: Mobile and accessible create-to-settlement journeys including failure and dispute paths.

### PACT-093 — Build the buyer acceptance and funding journey

**High · 200 points · draft-not-published**

**Why:** Let a client understand and fund an agreement from a shared link.

**Depends on:** PACT-007, PACT-071, PACT-078, PACT-060, PACT-061, PACT-080

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show immutable terms, exact asset/amount/fees, resolver and cancellation policy before consent
- [ ] Complete signing and recovery states without implying funds arrived early

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Browser integration covers accept/fund, wallet rejection and reload after submit. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-094 — Build the seller agreement creation and sharing journey

**High · 200 points · draft-not-published**

**Why:** Let a seller create a comprehensible payable agreement.

**Depends on:** PACT-007, PACT-071, PACT-078

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Collect deliverable, amount, due/review dates and parties with validation
- [ ] Preview accepted terms and create a revocable share link

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Mobile and keyboard flows cover invalid terms, saving and stale edits. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-095 — Build the approval and payment-release journey

**High · 200 points · draft-not-published**

**Why:** Let buyers review a specific revision before authorizing payment.

**Depends on:** PACT-035, PACT-036, PACT-060, PACT-079, PACT-080, PACT-082

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show delivered revision and exact payout preview with warnings
- [ ] Handle disputed, changed, failed and confirmed outcomes

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Browser tests reject stale approval and verify final receipt balances. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-096 — Build the dispute and refund participant journey

**High · 200 points · draft-not-published**

**Why:** Let both parties follow disagreement and refund progress.

**Depends on:** PACT-007, PACT-008, PACT-081, PACT-082

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show evidence permissions, resolution rules and actual money status
- [ ] Support mutual cancellation, dispute creation and resolved allocations

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Two-role browser scenarios cover denial, timeout and refund failure. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-097 — Build the resolver review and signing workspace

**High · 200 points · draft-not-published**

**Why:** Give designated resolvers a constrained case workflow.

**Depends on:** PACT-008, PACT-060, PACT-081, PACT-087

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show immutable agreement/evidence and allocation validation
- [ ] Require explicit signing with recipient/amount preview and audit trace

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Resolver cannot change terms or release to arbitrary recipients. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-098 — Implement application routing and durable pact URLs

**Medium · 150 points · draft-not-published**

**Why:** Keep shared links and navigation working on reload.

**Depends on:** PACT-017, PACT-071

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Route public invite, private pact, receipt, profile and support states
- [ ] Handle unauthenticated deep links without leaking details

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Reload/back/forward and expired-invite browser checks pass. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-099 — Implement the role-aware home inbox

**Medium · 150 points · draft-not-published**

**Why:** Show users which agreements need their next action.

**Depends on:** PACT-022, PACT-077, PACT-085

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Separate buyer/seller views with statuses and freshness indicators
- [ ] Support stable pagination and empty/loading/error states

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Browser fixtures exercise many pacts and role switching. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-100 — Implement seller delivery and revision uploads

**Medium · 150 points · draft-not-published**

**Why:** Make proof-of-delivery submission understandable.

**Depends on:** PACT-075, PACT-079, PACT-034

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show upload progress, revision history and explicit submission confirmation
- [ ] Keep private evidence inaccessible through public links

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Failed upload and duplicate submit recover without duplicate revisions. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-101 — Implement pact detail and event timeline

**Medium · 150 points · draft-not-published**

**Why:** Let both parties understand the agreement's current state.

**Depends on:** PACT-073, PACT-079, PACT-082, PACT-085

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Distinguish work updates, money movement and off-chain notifications
- [ ] Show authoritative as-of ledger and pending operations

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Out-of-order updates do not roll a completed pact backwards. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-102 — Implement private receipt and export UI

**Medium · 150 points · draft-not-published**

**Why:** Give users a useful record of payment and agreement.

**Depends on:** PACT-082, PACT-067

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Render amounts/fees, outcome and explorer reference accurately
- [ ] Export a receipt without private evidence or misleading completed labels

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Compare exports for released, refunded and split-resolution cases. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-103 — Implement the repeat-client pact flow

**Medium · 150 points · draft-not-published**

**Why:** Reduce work for sellers doing another job with a client.

**Depends on:** PACT-071, PACT-094

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Copy permitted draft fields while creating a new identity and terms version
- [ ] Require new buyer acceptance and funding

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Copying a paid pact cannot reuse its escrow or approval. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-104 — Implement accessible notification center

**Medium · 150 points · draft-not-published**

**Why:** Make reminders and status updates actionable.

**Depends on:** PACT-084, PACT-085, PACT-091

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show deduplicated notifications linked to authorized pact routes
- [ ] Support read states and preferences without hiding unsettled obligations

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Keyboard and reload scenarios preserve notification state. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-105 — Integrate transaction previews into every money action

**Medium · 150 points · draft-not-published**

**Why:** Make all signing prompts understandable before wallet approval.

**Depends on:** PACT-058, PACT-059, PACT-060, PACT-093, PACT-095, PACT-096

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show signer, network, token, amounts, destination and warnings consistently
- [ ] Block intent mismatch and unsupported economic operations

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Funding/release/refund flows use the same reviewed preview boundary. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-106 — Implement session-expiry and account-change recovery

**Medium · 150 points · draft-not-published**

**Why:** Avoid losing drafts or exposing another account's agreements.

**Depends on:** PACT-064, PACT-098

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Preserve safe local draft state and clear private data on logout
- [ ] Reauthenticate before protected actions and recheck role eligibility

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Multi-tab account switching cannot execute with a stale session. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-107 — Implement mobile and touch interaction support

**Medium · 150 points · draft-not-published**

**Why:** Make the core workflow usable on a phone.

**Depends on:** PACT-093, PACT-094, PACT-095, PACT-096

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Fix modal/keyboard/file-input and wallet-return behavior on selected devices
- [ ] Maintain readable money summaries and reachable confirmation controls

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Record full mobile journeys at supported viewport/device sizes. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-108 — Implement agreement-page accessibility

**Medium · 150 points · draft-not-published**

**Why:** Support users navigating with keyboard and assistive technology.

**Depends on:** PACT-093, PACT-094, PACT-095, PACT-096, PACT-099

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Provide labels, focus restoration, announcements and meaningful error summaries
- [ ] Avoid color-only distinctions for money states

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Manual keyboard/screen-reader checks accompany automated accessibility results. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-109 — Implement honest offline and stale-data behavior

**Medium · 150 points · draft-not-published**

**Why:** Prevent cached information authorizing a payment.

**Depends on:** PACT-060, PACT-074, PACT-085, PACT-101

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Allow clearly marked read-only cached views where safe
- [ ] Require live revalidation before signing or reporting settlement

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Offline/reconnect scenarios cannot fabricate funded or paid state. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-110 — Build optional passkey onboarding screens

**Medium · 150 points · draft-not-published**

**Why:** Expose the tested account path without overwhelming new users.

**Depends on:** PACT-056, PACT-057, PACT-068, PACT-098

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Explain enrollment/recovery and supported device constraints
- [ ] Offer existing-wallet path when passkey capability is unavailable

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** New-device and cancellation journeys preserve the intended account. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-111 — Implement application error and retry boundaries

**Medium · 150 points · draft-not-published**

**Why:** Keep a failed feature from breaking active agreements.

**Depends on:** PACT-021, PACT-060, PACT-098

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Differentiate safe read retries from money-action reconciliation
- [ ] Provide actionable RPC/provider/unavailable messages with support references

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Injected failures preserve intent and never auto-repeat payment. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-112 — Publish a realistic non-financial demo mode

**Small · 100 points · draft-not-published**

**Why:** Let visitors understand the product before connecting a wallet.

**Depends on:** PACT-023, PACT-098

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Use clearly labeled simulated agreements without signing or real-fund prompts
- [ ] Provide buyer and seller walkthrough links

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Demo cannot accidentally submit against production contracts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-113 — Add safe link sharing and invite status views

**Small · 100 points · draft-not-published**

**Why:** Make links easy to share without leaking private data.

**Depends on:** PACT-071, PACT-094

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Support copy/share and display expiry/revocation to the owner
- [ ] Avoid placing evidence or signing tokens in share previews

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Revoked or guessed links cannot reveal private agreement contents. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-114 — Add user-facing asset and fee explanations

**Small · 100 points · draft-not-published**

**Why:** Explain what the user pays and receives.

**Depends on:** PACT-011, PACT-022, PACT-093

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show token/network, total deposit, protocol fee and net payout in plain language
- [ ] Avoid treating USDC as local bank money or guaranteed cash-out

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Nontechnical walkthrough participants can identify amount and recipient. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-115 — Implement currency-neutral deadline presentation

**Small · 100 points · draft-not-published**

**Why:** Avoid confusion over local time and on-chain deadlines.

**Depends on:** PACT-002, PACT-091, PACT-101

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show local and explicit timezone reference for due/review times
- [ ] Handle daylight-saving and invalid date entry consistently

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Boundary date fixtures match server canonical timestamps. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-116 — Publish support entrypoints and recovery guidance

**Small · 100 points · draft-not-published**

**Why:** Give users a practical path when a payment is stuck.

**Depends on:** PACT-050, PACT-090, PACT-111

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Link contextual guidance and safe support reference from failure states
- [ ] Separate pending settlement from dispute escalation

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Five failure fixtures lead to the documented recovery action. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

## Phase 6: Verified history and developer integrations

Exit gate: Opt-in profiles and receipts from paid outcomes with documented eligibility and SDK/CLI parity.

### PACT-117 — Project verified paid-agreement outcomes into reputation facts

**High · 200 points · draft-not-published**

**Why:** Build history from settlement evidence rather than submitted scores.

**Depends on:** PACT-005, PACT-048, PACT-073

**Starting points:** contracts/registry/src/reputation.rs; contracts/registry/src/trust_score.rs; backend/src/reputation; zk/src/score.ts
**Planned location:** backend/src/reputation/paid-history/ (proposed)

**Scope and acceptance:**

- [ ] Maintain separate paid, refunded, split-resolved and legacy categories
- [ ] Apply each final outcome once and exclude nonqualifying records

**Boundary:** No credit rating, human-identity guarantee, or equivalence between legacy and paid history.

**Validation / PR evidence:** Full event replay reproduces the same facts after duplicate or reordered input. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-118 — Implement deterministic reputation rules across clients

**High · 200 points · draft-not-published**

**Why:** Remove conflicting score formulas from the product.

**Depends on:** PACT-005, PACT-117, PACT-013

**Starting points:** contracts/registry/src/reputation.rs; contracts/registry/src/trust_score.rs; backend/src/reputation; zk/src/score.ts
**Planned location:** backend/src/reputation/paid-history/ (proposed)

**Scope and acceptance:**

- [ ] Version count/rate definitions and sample size with shared fixtures
- [ ] Migrate or clearly label legacy contract/CLI/ZK scores without equating them

**Boundary:** No credit rating, human-identity guarantee, or equivalence between legacy and paid history.

**Validation / PR evidence:** All consumers agree on zero-history, late, disputed and repeated-client examples. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-119 — Implement abuse-resistant eligibility and repeated-party limits

**High · 200 points · draft-not-published**

**Why:** Reduce cheap history inflation without claiming to identify every human.

**Depends on:** PACT-005, PACT-117

**Starting points:** contracts/registry/src/reputation.rs; contracts/registry/src/trust_score.rs; backend/src/reputation; zk/src/score.ts
**Planned location:** backend/src/reputation/paid-history/ (proposed)

**Scope and acceptance:**

- [ ] Exclude self-wallet deals and apply explicit repeated-counterparty eligibility rules
- [ ] Store reasons and expose uncertainty instead of a universal trust rating

**Boundary:** No credit rating, human-identity guarantee, or equivalence between legacy and paid history.

**Validation / PR evidence:** Synthetic collusion fixtures cannot inflate eligible counts without limit. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-120 — Implement profile ownership and account linking

**High · 200 points · draft-not-published**

**Why:** Let a user manage a public profile without stealing another wallet's history.

**Depends on:** PACT-054, PACT-055, PACT-070

**Starting points:** contracts/registry/src/reputation.rs; contracts/registry/src/trust_score.rs; backend/src/reputation; zk/src/score.ts
**Planned location:** backend/src/reputation/paid-history/ (proposed)

**Scope and acceptance:**

- [ ] Require both account controls for linking and record authorized changes
- [ ] Prevent history duplication across linked wallets and handle revocation explicitly

**Boundary:** No credit rating, human-identity guarantee, or equivalence between legacy and paid history.

**Validation / PR evidence:** Attack tests cover stolen session, one-sided linking and duplicate profiles. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-121 — Implement auditable reputation corrections

**High · 200 points · draft-not-published**

**Why:** Correct projection mistakes without secretly rewriting chain history.

**Depends on:** PACT-117, PACT-119, PACT-120

**Starting points:** contracts/registry/src/reputation.rs; contracts/registry/src/trust_score.rs; backend/src/reputation; zk/src/score.ts
**Planned location:** backend/src/reputation/paid-history/ (proposed)

**Scope and acceptance:**

- [ ] Append versioned corrections with reason and reviewer provenance
- [ ] Rebuild derived facts while retaining original settlement references

**Boundary:** No credit rating, human-identity guarantee, or equivalence between legacy and paid history.

**Validation / PR evidence:** Correction/replay tests preserve total counts and prevent arbitrary score overrides. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-122 — Implement opt-in public profile publishing

**Medium · 150 points · draft-not-published**

**Why:** Give users control over what app-hosted history is published.

**Depends on:** PACT-070, PACT-117, PACT-120

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Separate private pact evidence from public aggregates and selected receipts
- [ ] Support unpublishing while explaining public-chain visibility

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** An unpublished profile cannot be retrieved through the public endpoint. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-123 — Build seller profile and sample-size presentation

**Medium · 150 points · draft-not-published**

**Why:** Help clients interpret a seller's actual work history.

**Depends on:** PACT-118, PACT-122

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show verified counts, repeated clients, freshness and limitations
- [ ] Keep legacy/self-attested data visually distinct

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Profiles with zero/few/mixed outcomes never imply an unsupported guarantee. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-124 — Implement consented public completion receipts

**Medium · 150 points · draft-not-published**

**Why:** Make selected achievements shareable without revealing agreements.

**Depends on:** PACT-082, PACT-122

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Publish only explicitly allowed fields with a revocable app URL
- [ ] Keep payment evidence verifiable and warn that chain data itself is public

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** Private attachments and participant contact data are absent from exports. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-125 — Build the public receipt verification page

**Medium · 150 points · draft-not-published**

**Why:** Let clients inspect the source of a claimed completed deal.

**Depends on:** PACT-067, PACT-124

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Show network, contract, outcome and canonical transaction reference
- [ ] Distinguish valid receipt evidence from proof of work quality

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Forged/missing/stale receipt examples have clear failure states. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-126 — Implement reputation freshness and cache reconciliation

**Medium · 150 points · draft-not-published**

**Why:** Keep public claims aligned with indexed settlement state.

**Depends on:** PACT-074, PACT-117, PACT-121

**Starting points:** contracts/registry/src/reputation.rs; contracts/registry/src/trust_score.rs; backend/src/reputation; zk/src/score.ts
**Planned location:** backend/src/reputation/paid-history/ (proposed)

**Scope and acceptance:**

- [ ] Version cache keys and invalidate after final facts/corrections
- [ ] Expose stale status when the indexer cannot establish freshness

**Boundary:** No credit rating, human-identity guarantee, or equivalence between legacy and paid history.

**Validation / PR evidence:** Cache failure and replay do not resurrect superseded counts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-127 — Add new paid-history methods to the JS SDK

**Medium · 150 points · draft-not-published**

**Why:** Let other Stellar products read Pactum facts.

**Depends on:** PACT-089, PACT-117, PACT-124

**Starting points:** sdk/js/src; packages/cli/src
**Planned location:** sdk/js/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Expose typed profile/receipt endpoints and exact IDs with versioned errors
- [ ] Keep existing on-chain reputation methods explicitly legacy-compatible

**Boundary:** Keep legacy calls explicit and never request user secrets for read-only methods.

**Validation / PR evidence:** Consumer fixtures exercise empty, private, stale and corrected histories. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-128 — Update CLI paid-history and receipt inspection

**Medium · 150 points · draft-not-published**

**Why:** Make the command-line view match the application.

**Depends on:** PACT-127

**Starting points:** sdk/js/src; packages/cli/src
**Planned location:** sdk/js/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Remove misleading independent score calculation for new paid profiles
- [ ] Print verifiable receipt links and distinguish network/history type

**Boundary:** Keep legacy calls explicit and never request user secrets for read-only methods.

**Validation / PR evidence:** CLI and API vectors agree for mixed legacy/paid records. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-129 — Implement profile export and data-access controls

**Medium · 150 points · draft-not-published**

**Why:** Let users retrieve their records and control app-hosted visibility.

**Depends on:** PACT-070, PACT-120, PACT-122

**Starting points:** backend/src/routes; backend/src/openapi/openapi.ts; backend/src/db
**Planned location:** backend/src/routes/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Export owned pact metadata and profile settings with exact amounts
- [ ] Separate deletion of app data from immutable chain evidence

**Boundary:** Use versioned endpoints and enforce actor/object authorization at every private boundary.

**Validation / PR evidence:** One user's export never includes another party's private evidence. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-130 — Publish reputation interpretation guidance

**Small · 100 points · draft-not-published**

**Why:** Explain exactly what the public history means.

**Depends on:** PACT-118, PACT-119, PACT-123

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Document qualifying deals, sample size and abuse limitations
- [ ] Avoid creditworthiness or guaranteed-quality claims

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** Examples map directly to implemented fixtures. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-131 — Add profile privacy and visibility settings UI

**Small · 100 points · draft-not-published**

**Why:** Make public sharing an intentional choice.

**Depends on:** PACT-122, PACT-129

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Preview the precise public fields before opt-in
- [ ] Show revocation and on-chain permanence clearly

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** A new profile starts unpublished and toggles match API behavior. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-132 — Publish a read-only reputation integration example

**Small · 100 points · draft-not-published**

**Why:** Demonstrate how another product can consume verified history.

**Depends on:** PACT-127, PACT-130

**Starting points:** sdk/js/src; packages/cli/src
**Planned location:** sdk/js/src/payments/ (proposed)

**Scope and acceptance:**

- [ ] Provide a runnable testnet example with fresh/private/unknown states
- [ ] Require consumers to inspect evidence type and sample size

**Boundary:** Keep legacy calls explicit and never request user secrets for read-only methods.

**Validation / PR evidence:** Run the example against documented fixtures without privileged keys. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

## Phase 7: Operations, security and staging

Exit gate: Reproducible staging, monitoring, backups, key controls and staffed dispute operations.

### PACT-133 — Create a reproducible full-stack staging deployment

**High · 200 points · draft-not-published**

**Why:** Run the payment product with its real dependencies in isolation.

**Depends on:** PACT-019, PACT-024, PACT-052, PACT-076, PACT-098

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Deploy API, UI, workers, DB, object storage and pinned network config
- [ ] Keep testnet/mainnet credentials and data stores separate

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** A clean environment completes a funded pact without manual DB edits. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-134 — Implement sponsor and resolver key management

**High · 200 points · draft-not-published**

**Why:** Keep privileged signing powers out of application bundles and ordinary jobs.

**Depends on:** PACT-004, PACT-062, PACT-087

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Use scoped production signing integration and rotation procedure
- [ ] Separate sponsor and resolver permissions with audit logs

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Rotation and unauthorized-sign tests show the correct authority boundary. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-135 — Implement backup and recovery of payment projections

**High · 200 points · draft-not-published**

**Why:** Recover data and evidence without inventing chain state.

**Depends on:** PACT-069, PACT-074, PACT-075, PACT-133

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Back up databases and encrypted evidence/key dependencies with defined recovery targets
- [ ] Rebuild projection from approved sources and reconcile unsettled funds

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Restore into a clean environment and document recoverable/unrecoverable data. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-136 — Implement dependency outage and settlement monitoring

**High · 200 points · draft-not-published**

**Why:** Detect stalled pacts before users rely on wrong status.

**Depends on:** PACT-036, PACT-074, PACT-076, PACT-133

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Monitor RPC/provider/indexer/outbox/sponsor health and money reconciliation
- [ ] Alert on actionably defined errors without private evidence in telemetry

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Fault injection produces alerts and a documented responder action. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-137 — Harden production access and supply-chain configuration

**High · 200 points · draft-not-published**

**Why:** Reduce privileged exposure across deploy and app surfaces.

**Depends on:** PACT-004, PACT-019, PACT-070, PACT-075, PACT-134

**Starting points:** SECURITY.md; contracts/registry/src/reentrancy.rs; .github/workflows/security-audit.yml
**Planned location:** docs/security/ (proposed)

**Scope and acceptance:**

- [ ] Constrain service permissions, secrets access, CORS/CSRF/CSP and artifact provenance
- [ ] Pin release dependencies and review third-party script access to wallet flows

**Boundary:** Do not represent this task as an independent audit or blanket safety certification.

**Validation / PR evidence:** Security checks include secret scans, unauthorized admin access and build provenance. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-138 — Implement release build and environment promotion pipeline

**Medium · 150 points · draft-not-published**

**Why:** Promote the same reviewed artifacts through environments.

**Depends on:** PACT-019, PACT-052, PACT-133

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Attach contract/ABI/frontend/backend hashes and compatibility manifests
- [ ] Require explicit production approval and preserve rollback artifacts

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** A staging promotion rehearsal rejects mismatched manifests. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-139 — Implement operational dispute queue and escalation alerts

**Medium · 150 points · draft-not-published**

**Why:** Give real users a staffed resolution process.

**Depends on:** PACT-008, PACT-087, PACT-097, PACT-136

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Track assigned resolver, case age and response target with audit trail
- [ ] Escalate unavailable/conflicted resolver under approved policy

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Practice an unattended case through the documented fallback. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-140 — Implement workload and resource budget checks

**Medium · 150 points · draft-not-published**

**Why:** Measure real user flows under an agreed pilot load.

**Depends on:** PACT-077, PACT-083, PACT-099, PACT-133

**Starting points:** contracts/registry/src/test.rs; backend/src/indexer/listener.test.ts; frontend/tests; zk/test
**Planned location:** tests/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Record API latency, provider quotas, contract resources and browser responsiveness
- [ ] Set measured pilot limits instead of inheriting unverified 10k-rps claims

**Boundary:** Feature issues include their own tests; this task addresses the named cross-component or adversarial gap.

**Validation / PR evidence:** Load report identifies saturation and graceful degradation behavior. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-141 — Implement storage TTL and archival operations

**Medium · 150 points · draft-not-published**

**Why:** Keep long-lived pacts actionable after inactive periods.

**Depends on:** PACT-046, PACT-074, PACT-136

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Schedule bounded TTL upkeep and monitor restore needs with cost limits
- [ ] Separate absent, archived and network-unavailable states

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Rehearse aged-pact read/action restoration against supported artifacts. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-142 — Implement deployment rollback and incident procedures

**Medium · 150 points · draft-not-published**

**Why:** Recover from a bad release while preserving unsettled funds.

**Depends on:** PACT-047, PACT-135, PACT-138

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Separate app rollback from immutable escrow obligations and contract upgrade procedures
- [ ] Document intake pause, reconciliation and user communication ownership

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Tabletop exercise follows one failed release through safe recovery. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-143 — Publish the production operations handbook

**Small · 100 points · draft-not-published**

**Why:** Make the product operable by someone other than its author.

**Depends on:** PACT-134, PACT-136, PACT-139, PACT-141, PACT-142

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Document startup, alerts, credentials rotation, backup and dispute response
- [ ] Link exact run commands and escalation ownership

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** Another maintainer follows a staging incident walkthrough. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-144 — Publish measured pilot costs and capacity limits

**Small · 100 points · draft-not-published**

**Why:** Make fee sponsorship and service costs sustainable.

**Depends on:** PACT-062, PACT-075, PACT-140, PACT-141

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Estimate costs from measured transactions/storage/reminders at proposed pilot volume
- [ ] Document spending caps and what users see when sponsorship is exhausted

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Recalculate estimates from the attached benchmark evidence. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

## Phase 8: Gated private reputation extension

Exit gate: One holder-bound claim with authenticated roots, hostile-witness tests and explicit review gates.

### PACT-145 — Design and prototype holder-bound private reputation claims

**High · 200 points · draft-not-published**

**Why:** Prevent a proof built from public data being impersonated by anyone.

**Depends on:** PACT-005, PACT-006, PACT-118, PACT-120

**Starting points:** zk/src; zk/circuits; backend/src/relayer/stateProofGenerator.ts; frontend/src/lib/verifiedReputation.ts
**Planned location:** contracts/reputation_snapshot/ (proposed, subject to root-authority decision)

**Scope and acceptance:**

- [ ] Define one precise claim and bind witness possession to an authorized holder commitment
- [ ] Document what remains public, anonymity limits, recovery and compromised-secret behavior

**Boundary:** Keep synthetic header proofs disabled; no production privacy claim before independent review.

**Validation / PR evidence:** Threat-model review and prototype reject use of another user's public leaf alone. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-146 — Implement authenticated versioned reputation snapshots

**High · 200 points · draft-not-published**

**Why:** Give the verifier a trustworthy root and clear freshness policy.

**Depends on:** PACT-117, PACT-121, PACT-145

**Starting points:** zk/src; zk/circuits; backend/src/relayer/stateProofGenerator.ts; frontend/src/lib/verifiedReputation.ts
**Planned location:** contracts/reputation_snapshot/ (proposed, subject to root-authority decision)

**Scope and acceptance:**

- [ ] Bind root to network, registry, schema, epoch and eligibility definition
- [ ] Publish reproducible snapshot evidence and a reviewed root authority/anchoring policy

**Boundary:** Keep synthetic header proofs disabled; no production privacy claim before independent review.

**Validation / PR evidence:** Tampered, stale or wrong-network roots cannot be accepted by policy. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-147 — Implement the narrow threshold circuit and hostile-witness tests

**High · 200 points · draft-not-published**

**Why:** Prove the approved private claim without unsupported guarantees.

**Depends on:** PACT-145, PACT-146

**Starting points:** zk/src; zk/circuits; backend/src/relayer/stateProofGenerator.ts; frontend/src/lib/verifiedReputation.ts
**Planned location:** contracts/reputation_snapshot/ (proposed, subject to root-authority decision)

**Scope and acceptance:**

- [ ] Constrain ranges, membership, holder secret and verifier/session binding
- [ ] Reject forged counts, wrong holder, invalid path and changed threshold

**Boundary:** Keep synthetic header proofs disabled; no production privacy claim before independent review.

**Validation / PR evidence:** Adversarial circuit tests run against pinned artifacts; independent crypto review remains a release gate. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-148 — Integrate browser-local proof generation

**Medium · 150 points · draft-not-published**

**Why:** Keep private witnesses out of backend requests.

**Depends on:** PACT-147, PACT-056

**Starting points:** zk/src; zk/circuits; backend/src/relayer/stateProofGenerator.ts; frontend/src/lib/verifiedReputation.ts
**Planned location:** contracts/reputation_snapshot/ (proposed, subject to root-authority decision)

**Scope and acceptance:**

- [ ] Generate in a worker with explicit user consent and cancellation
- [ ] Version artifacts and fail clearly on unsupported devices or missing credentials

**Boundary:** Keep synthetic header proofs disabled; no production privacy claim before independent review.

**Validation / PR evidence:** Network inspection confirms no private witness upload. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-149 — Implement strict proof verification and replay policy

**Medium · 150 points · draft-not-published**

**Why:** Accept only claims for the intended verifier and current snapshot.

**Depends on:** PACT-146, PACT-147

**Starting points:** zk/src; zk/circuits; backend/src/relayer/stateProofGenerator.ts; frontend/src/lib/verifiedReputation.ts
**Planned location:** contracts/reputation_snapshot/ (proposed, subject to root-authority decision)

**Scope and acceptance:**

- [ ] Require trusted root, claim version, threshold, context and freshness
- [ ] Track presentation replay where applicable without claiming unlinkability beyond the design

**Boundary:** Keep synthetic header proofs disabled; no production privacy claim before independent review.

**Validation / PR evidence:** Replays, wrong audience and obsolete roots are rejected. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-150 — Build gated private-claim presentation UI

**Medium · 150 points · draft-not-published**

**Why:** Explain exactly what the user proves and discloses.

**Depends on:** PACT-148, PACT-149, PACT-123

**Starting points:** frontend/src; frontend-dashboard-remote/src; frontend-wizard-remote/src
**Planned location:** frontend/src/features/pacts/ (proposed)

**Scope and acceptance:**

- [ ] Preview the claim, public signals and expiry before sharing
- [ ] Keep the feature disabled until the crypto and privacy review passes

**Boundary:** Do not infer settled money from local state; server confirmation remains distinct from chain confirmation.

**Validation / PR evidence:** Usability and malformed-proof fixtures show correct claims and failures. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-151 — Publish verifier integration and artifact provenance guide

**Small · 100 points · draft-not-published**

**Why:** Let third parties verify the same bounded claim safely.

**Depends on:** PACT-147, PACT-149

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Document required root authority and context checks plus proving-key provenance
- [ ] Provide positive/negative vectors and honest setup assumptions

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** A separate verifier reproduces acceptance and rejection examples. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-152 — Publish private-claim compatibility and resource results

**Small · 100 points · draft-not-published**

**Why:** Decide whether the extension is usable on target devices.

**Depends on:** PACT-148, PACT-150

**Starting points:** contracts/registry/src/test.rs; backend/src/indexer/listener.test.ts; frontend/tests; zk/test
**Planned location:** tests/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Record proving time, memory and failure rates on supported devices
- [ ] Define activation criteria and an accessible fallback without proof claims

**Boundary:** Feature issues include their own tests; this task addresses the named cross-component or adversarial gap.

**Validation / PR evidence:** Evidence determines enable/defer rather than an assumed performance promise. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

## Phase 9: Integrated validation and controlled release

Exit gate: Real testnet journeys, independent review evidence, recovery rehearsal and explicit release approval.

### PACT-153 — Verify end-to-end money and permission journeys on staging

**High · 200 points · draft-not-published**

**Why:** Check the integrated product rather than isolated feature tests.

**Depends on:** PACT-051, PACT-093, PACT-094, PACT-095, PACT-096, PACT-097, PACT-117, PACT-133

**Starting points:** contracts/registry/src/test.rs; backend/src/indexer/listener.test.ts; frontend/tests; zk/test
**Planned location:** tests/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Cover accept/fund/deliver/revise/approve/refund/dispute and recovery for both roles
- [ ] Reconcile all amounts and permissions with actual network state

**Boundary:** Feature issues include their own tests; this task addresses the named cross-component or adversarial gap.

**Validation / PR evidence:** Reproducible browser plus testnet evidence contains no mocked settlement success. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-154 — Prepare deployed-code security review and findings gate

**High · 200 points · draft-not-published**

**Why:** Make the money-moving release reviewable by an independent specialist.

**Depends on:** PACT-004, PACT-028, PACT-051, PACT-057, PACT-137, PACT-153

**Starting points:** SECURITY.md; contracts/registry/src/reentrancy.rs; .github/workflows/security-audit.yml
**Planned location:** docs/security/ (proposed)

**Scope and acceptance:**

- [ ] Package source/artifact mapping, threat model, invariants and reproducible tests
- [ ] Record all findings, severity, owner and launch disposition; unknown remediation is re-scoped

**Boundary:** Do not represent this task as an independent audit or blanket safety certification.

**Validation / PR evidence:** Independent review availability is an external dependency; unresolved critical/high findings block launch. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-155 — Run destructive recovery and reconciliation rehearsals

**High · 200 points · draft-not-published**

**Why:** Prove users can recover when dependencies and processes fail.

**Depends on:** PACT-135, PACT-136, PACT-139, PACT-142, PACT-153

**Starting points:** contracts/registry/src/test.rs; backend/src/indexer/listener.test.ts; frontend/tests; zk/test
**Planned location:** tests/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Exercise killed workers, provider outage, lost response, restore and resolver absence
- [ ] Verify no double release and every unsettled pact has an accountable recovery path

**Boundary:** Feature issues include their own tests; this task addresses the named cross-component or adversarial gap.

**Validation / PR evidence:** Publish incident timelines and invariant checks from isolated staging. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Changes trust boundaries, coordinates difficult state/authority behavior, or requires adversarial integration evidence.

### PACT-156 — Validate onboarding and payment comprehension with pilot users

**Medium · 150 points · draft-not-published**

**Why:** Check whether real people understand and can finish the product flow.

**Depends on:** PACT-001, PACT-107, PACT-108, PACT-114, PACT-153

**Starting points:** docs/planning/payment-pacts/architecture.md
**Planned location:** docs/product/ (proposed)

**Scope and acceptance:**

- [ ] Observe both roles completing tasks and explaining held funds/fees/disputes
- [ ] Record dropout reasons and prioritize blocking usability findings

**Boundary:** Exclude unrelated audiences, lending and marketplace discovery.

**Validation / PR evidence:** Report observed completion and comprehension without claiming market fit from a tiny sample. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-157 — Run a capped testnet pilot and evaluate activation metrics

**Medium · 150 points · draft-not-published**

**Why:** Measure repeated use before authorizing real funds.

**Depends on:** PACT-136, PACT-144, PACT-155, PACT-156

**Starting points:** docs/planning/payment-pacts/architecture.md
**Planned location:** docs/product/ (proposed)

**Scope and acceptance:**

- [ ] Track accepted-to-funded conversion, completion, repeat seller use and support burden
- [ ] Set proceed/iterate thresholds before the pilot and record actual results

**Boundary:** Exclude unrelated audiences, lending and marketplace discovery.

**Validation / PR evidence:** Provide de-identified cohort metrics; incentives do not count as organic demand proof. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-158 — Produce and execute the approved production launch checklist

**Medium · 150 points · draft-not-published**

**Why:** Release only the feature set that passed all required gates.

**Depends on:** PACT-052, PACT-138, PACT-143, PACT-154, PACT-155, PACT-157

**Starting points:** docker-compose.yml; .github/workflows; backend/src/workers; backend/src/indexer/ttl-monitor.ts
**Planned location:** deploy/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Verify resolver staffing, manifests, support, security findings and money caps
- [ ] Require a separate explicit deployment approval and document rollback ownership

**Boundary:** Production actions need release authorization; outages must not silently alter accepted pact rules.

**Validation / PR evidence:** Dry-run succeeds first; no mainnet deployment merely because this issue exists. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** A standard feature or integration step with defined prerequisites, multiple states and focused regression coverage.

### PACT-159 — Publish user onboarding and dispute documentation

**Small · 100 points · draft-not-published**

**Why:** Explain the launched product in plain language.

**Depends on:** PACT-114, PACT-116, PACT-130, PACT-156

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Cover setup, assets, funds custody, approvals, fees, cancellation and dispute limits
- [ ] Match screenshots and wording to the actually enabled feature set

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** Nontechnical readers can identify who controls release and how to seek help. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.

### PACT-160 — Publish the release evidence and contributor handover

**Small · 100 points · draft-not-published**

**Why:** Make completion and future maintenance traceable.

**Depends on:** PACT-012, PACT-144, PACT-157, PACT-158, PACT-159

**Starting points:** README.md; CONTRIBUTING.md; docs; sdk/js/README.md
**Planned location:** docs/payment-pacts/ (proposed)

**Scope and acceptance:**

- [ ] Link reviewed artifacts, fulfilled issues, deployment versions and remaining gaps
- [ ] Provide accurate Stellar/SCF integration narrative and contributor attribution

**Boundary:** Documentation must match demonstrable behavior; no empty feature claims.

**Validation / PR evidence:** No reward or grant guarantees; release notes match the shipped state. Include a linked issue, exact changed behavior and relevant test results; for UI include responsive screenshots, for money movement include transaction/artifact references. No secrets in evidence.

**Complexity basis:** Bounded output using agreed interfaces or existing supporting mechanisms; no new authority model.
