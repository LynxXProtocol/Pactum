# Proposed product and architecture

## First users and scope

Independent service providers and existing clients exchanging small digital deliverables. Recruitment should start with pairs who already know what job they intend to buy; Pactum does not need to solve marketplace discovery before its first useful transaction. Pilot success measures acceptance-to-funding conversion, completed funded pacts, repeat seller use, dispute burden and whether both parties understand who controls funds. Thresholds are set before the pilot; no invented retention target is presented as demand evidence.

First release: a shareable link; one named buyer and seller; one agreed deliverable with revision history; one total amount in supported Stellar USDC; one settlement; private evidence; explicit approval, mutual cancellation or named dispute resolution; an accurate receipt; opt-in public completion facts. Display agreed fees and expected net payout before acceptance. No platform fee is assumed until product economics are reviewed; provider/network fees remain explicit.

## Trust and authority

The seller defines an offer. The buyer accepts a particular version and funds the bound escrow. Accepted economic terms are immutable: network, asset, amount, seller, buyer, escrow/provider version, due date, review policy, cancellation/refund rule, resolver and fee schedule. A material change requires a new jointly accepted version and the provider's supported transition; never silently rewrite a funded agreement.

The seller submits a specific delivery revision. The buyer approves that revision. Only the actual configured provider authorization path can release funds. If a separate release signer is required, disclose its authority, availability dependency and recovery path. Do not describe that arrangement as permissionless or fully autonomous. The backend builds/relays verified intents; it cannot impersonate buyer or seller.

The resolver sees case evidence only after an authorized dispute. A resolution can allocate funds only between agreed participants under the supported provider rules. Unavailable/conflicted resolvers need a defined fallback before real-money launch. Platform support cannot override a contract just by editing the database.

No release is triggered solely by client silence in the default proposal. A missed review deadline enables escalation. Work quality requires an accountable human decision; neither a hash nor a smart contract assesses whether a design is good. Reminder or keeper services submit permitted transactions; time passing does not itself execute a transaction.

## State model

Track **agreement**, **work**, **funding** and **transaction attempt** separately. A database response, signed transaction, submitted transaction and successful settlement are different events.

| State/action                | Authorized actor              | Required evidence / result                                                        |
| --------------------------- | ----------------------------- | --------------------------------------------------------------------------------- |
| Draft → Offered             | Seller                        | Valid, versioned terms and invitation                                             |
| Offered → Accepted          | Named buyer                   | Authenticated acceptance of exact terms digest; no payment implied                |
| Accepted → Funded           | Buyer or supported payer path | Confirmed credited asset/amount in the correctly bound escrow                     |
| Funded → Submitted          | Seller                        | Immutable revision and private evidence reference                                 |
| Submitted → Approved        | Buyer                         | Approval bound to current revision; no active dispute                             |
| Approved → Released         | Provider-authorized signer    | Confirmed transfer to seller and exact fee accounting                             |
| Active → Disputed           | Eligible participant          | Provider dispute state blocks release                                             |
| Disputed → Resolved         | Named resolver                | Approved recipient allocations with confirmed settlement                          |
| Active → Cancelled/Refunded | Policy-authorized actors      | Required consent and confirmed refund; cancellation request alone is not a refund |
| Unfunded offer → Expired    | Time/policy                   | No funds to return; no negative reputation inferred                               |

Use a pending intent overlay rather than prematurely changing canonical money state. Partial funding, extra deposits, terminal-state deposits and third-party deposits need a recorded provider-compatible policy. Never credit them to the wrong client or count them as a completed paid deal. Unsupported cases block launch until a safe exit exists. Local optimistic UI must never decide financial completion.

## Components

```mermaid
flowchart LR
    UI[Payment-link app] --> Wallet[Wallet adapter / optional passkey account]
    UI --> API[Authenticated Pactum API]
    Wallet --> Escrow[Reviewed Stellar escrow]
    API --> Store[Private terms / evidence / outbox]
    Escrow --> Indexer[Canonical event indexer]
    Indexer --> DB[Versioned projections and receipts]
    DB --> API
    Escrow --> Binding[Pact binding / verified outcome adapter]
    Binding --> Registry[Pactum registry paid-history namespace]
    Registry --> Snapshot[Gated reputation snapshot and proofs]
```

Recommended settlement strategy: integrate Trustless Work behind a versioned adapter after testnet conformance. A proposed non-custodial binding/finalization component associates escrow state with the registry and checks actual authorized contract state. Passing a backend-supplied transaction hash to Rust is not a proof. If the provider does not expose enough authenticated state for this linkage, the phase-zero decision must either select an explicitly attested trust model with honest labeling or re-plan the implementation. A custom escrow contract is a separate decision and cannot be disguised as a small adapter task.

Keep the registry's staking funds and old attestor dispute machinery outside payment custody. Use a separate paid-pact namespace and settlement-origin checks. Old self-attested outcomes remain legacy history. Keep one backend service plus dedicated workers initially, with clear modules; use the existing PostgreSQL/Timescale infrastructure rather than introduce new databases for every feature. A transactional outbox handles reminders and status side effects. Redis is a performance layer; correctness survives its loss.

Retain the host/remotes initially while extracting shared payment code. A deployment decision may consolidate them if independent deployment brings no demonstrated value; do not maintain two architectures simultaneously. The first production UI disables mesh/rollup/bridge experiments. Use one host-owned wallet/session and query cache.

## Data and API contract

Proposed entities: user/profile, verified account binding, pact, immutable terms version, party acceptance, network-qualified escrow binding, delivery revision, evidence object, transaction intent/attempt, indexed event, settlement receipt, dispute case/resolution, notification preference, outbox job, paid-history fact and append-only correction.

Use internal opaque IDs plus explicit network/contract/on-chain ID fields. Encode u64 IDs and token integer amounts as decimal strings across JSON. Do not calculate money with JavaScript floats. Store asset identity as issuer/token-contract identity, not ticker alone. Hash a canonical, versioned terms object; include relevant economic fields and domain separation. Indexer checkpoints and projections commit atomically with unique event identities. Existing schema migrations remain immutable.

Version the new API under an agreed prefix such as `/api/v1/pacts`; do not silently reinterpret old `/commitments`. Separate command-intent endpoints from read models. Use authenticated object-level authorization for drafts, private pacts, attachments, receipts and dispute cases. Invite URLs are high-entropy, revocable and expiring; possession of a link does not confer wallet ownership or payment authority. Require idempotency keys on economic commands and reject reuse with different intent. Expose source ledger and freshness on derived status responses.

Wallets Kit is a connector option. G-account and C-account login use appropriate validated challenge flows; an address returned by a modal is not a session. Passkey onboarding also requires deployed account compatibility, domain/recovery design and real device evidence. Keep sponsor keys server-side, bound to allowlisted actions, budgets and expiry. Session authentication does not authorize arbitrary escrow operations.

## Privacy and reputation

Public chain transfers and contract records may reveal participants, amounts and timing. Encrypting evidence does not hide those facts. Keep personal terms, deliverables and correspondence out of chain events and public previews. Evidence uses reviewed encryption, authorized retrieval, bounded uploads, restricted content rendering and retention controls. Recovery must include the keys needed to read retained evidence. Dispute disclosure is intentional and recorded.

Public profiles start private. Show factual counts, completion timing and sample size with explicit eligibility, repeat-party limits, freshness and evidence type. A released payment is not proof of workmanship or independent-human identity. Do not give legacy self-attestations the same badge as settled paid agreements. Any future score must have a single versioned definition across contract, API, SDK and proof; prioritize descriptive history for initial launch.

The optional ZK extension proves one defined threshold claim. It must bind witness possession to an authorized holder, authenticate the snapshot root, enforce freshness and verifier context, and disclose its trust assumptions. Downloading public snapshot data alone must not let anyone impersonate an account. A separate signed claim that reveals a wallet must not be advertised as anonymous. Root ownership, secret recovery, replay/nullifier policy, proving artifacts and setup assumptions require review. The existing synthetic ledger-header proof path is not suitable evidence. The core payment release is independent of ZK availability.

## Releases and operational acceptance

R0: interfaces, provider feasibility, threat model and supported product policy approved. R1: complete testnet payment loop with external wallets and safe failure paths. R2: private evidence, dispute operations, receipts/profiles and repeat-use pilot. R3: mainnet only after independent deployed-code review, recovery rehearsal, resolver staffing, monitoring and explicit owner authorization. Passkeys and ZK are enabled only if their separate gates pass; exclusion is visible in release documentation.

Required evidence includes contract authorization and conservation tests, ABI/event fixtures, API ownership tests, worker replay/restart tests, browser buyer/seller/resolver journeys, real supported-wallet/device flows, testnet transactions, resource budgets, accessibility and usability observations, dependency outage handling and backup restore. Ordinary feature issues include their own tests; dedicated validation issues exercise system-level properties. Points do not purchase an external audit, legal advice, infrastructure credits or operating staff. Those dependencies require separate resources.

Production needs a support/resolver owner, on-call ownership, constrained signing keys, budgeted sponsorship, evidence retention policy, asset/provider availability monitoring, release artifact provenance, TTL upkeep and a documented exit/recovery path. Do not enable intake before every supported financial state has a user-understandable recovery path.
