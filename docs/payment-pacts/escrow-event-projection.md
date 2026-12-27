# Confirmed Escrow Event Projection into Pact State (`PACT-073` / Issue #427)

Primary module: `backend/src/indexer/payments/`  
Migration: `backend/src/db/migrations/019_pact_payment_projections.sql`

## 1. Supported Event Versions and Interfaces

The payment event projector decodes only explicitly versioned, confirmed events and fails closed on unknown versions, unconfirmed payloads, or malformed structures:

- **Registry settlement lifecycle events (`stlmtv1`)** — defined by PACT-044 (`contracts/registry/src/events.rs`, `SETTLEMENT_LIFECYCLE_VERSION = 1`):
  - Soroban topics: `["stlmtv1", pact_id: u64, operation_id: u64]`
  - Soroban value vector: `[version: u32, pact_id: u64, operation_id: u64, kind: u32, amount: i128, asset_flag: u32, (asset: Address)?, network_flag: u32, (network: BytesN<32>)?]`
  - Supported `kind` values: `0=created`, `1=attested`, `2=disputed`, `3=resolved`, `4=confirmed`, `5=failed`, `6=milestone_attested`.
- **Provider escrow events (`escrow.v1`)** — aligned with PACT-029 (`packages/settlement/src/provider.ts`):
  - Requires `schemaVersion: 'escrow.v1'`, `confirmed: true`, `providerId`, `eventId`, `pactId`, `operationId`, `kind`, `amountStroops` (non-negative decimal integer), and `ledgerSequence` (positive integer).
  - Supported `kind` values: `deployed`, `funding_pending`, `funded`, `approved`, `released`, `refunded`, `disputed`, `cancelled`.

## 2. Event Identity and Idempotency

- **Registry identity**: `registry:stlmtv1:<pactId>:<operationId>:<kind>`
- **Provider identity**: `provider:<providerId>:escrow.v1:<pactId>:<operationId>:<providerEventId>`
- Uniqueness is enforced at the persistence boundary via `pact_payment_events.event_identity` (`PRIMARY KEY`).
- Each event also records a SHA-256 `payload_digest` over canonical event fields. Reprocessing an identical event is a safe idempotent no-op; a different payload sharing the same `event_identity` is rejected with `PaymentEventConflictError`.

## 3. Transactional Projection and Checkpoint Advancement

`TransactionalPostgresPaymentIndexerStore` executes `decodeLedgerPaymentEvents` and then, inside a single PostgreSQL transaction protected by `pg_advisory_xact_lock` and `FOR UPDATE`:

1. Validates ledger linkage and checkpoint sequence.
2. Applies each canonical payment event to `pact_payment_events` and `pact_payment_projections`.
3. Inserts the finalized ledger into `indexed_ledgers`.
4. Advances `indexer_checkpoint`.

If any projection or checkpoint step fails, the entire transaction rolls back so the checkpoint never advances past unapplied events and failed checkpoints never leave partial projections. `TransactionalInMemoryPaymentIndexerStore` provides the same atomic commit/rollback semantics for deterministic unit tests.

## 4. Supported Payment-State Transitions

State transitions are validated against `PACT_PAYMENT_TRANSITIONS` (`@pactum/domain`, `pact-015.v1`):

- `draft` -> `awaiting_funding`, `cancelled`
- `awaiting_funding` -> `funding_pending`, `funded`, `cancelled`
- `funding_pending` -> `awaiting_funding`, `funded`, `cancelled`
- `funded` -> `released`, `refunded`
- `released`, `refunded`, `cancelled` -> terminal (no further transitions)
- Out-of-order events (`ledgerSequence < lastEventLedger`) fail closed with `PaymentTransitionError`.

## 5. Authorization and Privacy

`PaymentProjectionService` enforces service-boundary authorization:

- Reads (`getPaymentStatus`) require an authenticated `AuthenticatedSubject` who is a participant (`seller`, `buyer`, or `resolver`) on the pact, and return a sanitized view excluding amounts, terms, and party addresses.
- Writes (`projectConfirmedEvent`) require an `indexer_worker` caller and validate the pact reference before persistence.

## 6. Dependency Boundaries

- **PACT-044 (`contracts/registry/src/events.rs`, closed)**: Consumed via the `stlmtv1` XDR and structured event layout.
- **PACT-048 (closed)**: Consumed via `SettlementLifecycleKind::Confirmed` settlement confirmation events.
- **PACT-069 (open)**: `019_pact_payment_projections.sql` is additive and decoupled from `pacts` foreign keys so it remains compatible while the broader payment-domain relational schema is finalized.
