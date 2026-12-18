# Paginated Payment Pact inbox (PACT-077)

`GET /pacts` and its exact alias `GET /api/pacts` return the authenticated
subject's active and historical Payment Pact agreements with role/payment/work
filters, stable cursor pagination, and as-of ledger/freshness metadata.

The route lives in [`backend/src/routes/pacts/router.ts`](../../backend/src/routes/pacts/router.ts)
and delegates to [`queryPactInbox`](../../backend/src/routes/pacts/inbox.ts).
The OpenAPI contract is generated from `backend/src/openapi/openapi.ts`.

## Authentication and scope

- Requires an authenticated session bearer token: `Authorization: Bearer <token>`.
  Missing, malformed, revoked, or expired sessions fail closed with
  `401 UNAUTHORIZED`.
- Results are scoped at the route boundary to the subject's primary and linked
  addresses (`getSubjectAddresses`). A pact is visible only when the subject
  controls its `seller`, `buyer`, or `resolver` address.
- When one subject controls multiple roles on the same pact, the role follows
  the existing authorization priority: `seller`, then `buyer`, then `resolver`.
- `role=<role>` filters on that resolved role. The SQL predicate in
  `PostgresPactStore` mirrors the in-memory resolution so a seller who also
  controls the buyer address is not returned twice or under the wrong role.

## Compatibility

Before PACT-077 a bare `GET /pacts` (no query string) returned every visible
pact. That request shape keeps its existing behavior:

- `items` still contains every visible pact. Response fields (`next_cursor`,
  `limit`, `has_more`, `filter`, `as_of`, `freshness`) are additive and old
  clients can ignore them.
- For a bare legacy request, `limit` reports the effective item count (including
  `0` for an empty result), `has_more` is `false`, and `next_cursor` is `null`.
- Supplying **any** query parameter opts into paginated inbox semantics. If
  `limit` is omitted on such a request, the default page size is `20`.
- `limit` must be a canonical positive decimal integer from `1` through `100`.
  Unknown, duplicate, array, zero, negative, fractional, exponent, signed, or
  out-of-range parameters fail closed with `400 BAD_REQUEST`. Invalid or
  unsupported cursors fail with `400 INVALID_CURSOR` and a stable detail code.

New clients that want page metadata should send an explicit parameter, for
example `GET /api/pacts?limit=20` or `GET /api/pacts?role=seller&limit=20`.

## Query parameters

| Parameter | Type | Rules |
| --- | --- | --- |
| `role` | enum | `buyer`, `seller`, or `resolver`. Filters the resolved inbox role. |
| `payment_status` | enum | Canonical funding state from `PACT_FUNDING_STATES`: `draft`, `awaiting_funding`, `funding_pending`, `funded`, `released`, `refunded`, `cancelled`. |
| `work_status` | enum | Canonical delivery/work state: `no_delivery`, `awaiting_approval`, `approved`, `approval_stale`. |
| `cursor` | string | Opaque cursor from a prior `next_cursor`; 1-1024 characters. |
| `limit` | integer | Canonical decimal integer `1`-`100`; default `20` when any query parameter is present. |

Filters combine with AND. Values are matched against the canonical vocabulary
in [`status-mapping.md`](status-mapping.md); the inbox never collapses or
renames a state to make a filter match.

## Response

```json
{
  "items": [
    {
      "id": "pact-fixture-0001",
      "seller": "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
      "buyer": "GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
      "resolver": null,
      "status": "accepted",
      "currentVersion": 2,
      "acceptedVersion": 2,
      "termsHash": "synthetic-terms-hash",
      "terms": {
        "title": "Synthetic fixture",
        "description": "Fixture record for inbox documentation",
        "amountMinor": 50000,
        "currency": "USDC",
        "dueAt": "2026-12-31T00:00:00.000Z"
      },
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-04T00:00:00.000Z",
      "acceptedAt": "2026-01-04T00:00:00.000Z",
      "role": "seller",
      "paymentStatus": "funded",
      "workStatus": "awaiting_approval"
    }
  ],
  "next_cursor": null,
  "limit": 20,
  "has_more": false,
  "filter": { "role": "seller" },
  "as_of": {
    "ledger_sequence": 123456,
    "ledger_hash": "synthetic-ledger-hash",
    "ledger_closed_at": "2026-12-17T23:59:30.000Z",
    "observed_at": "2026-12-18T00:00:00.000Z"
  },
  "freshness": {
    "status": "fresh",
    "age_seconds": 30,
    "max_age_seconds": 60
  }
}
```

`next_cursor` is `null` on the final page when `has_more` is `false`, matching
the existing `/commitments` pagination convention.

## Stable cursor pagination

- Pages are ordered deterministically by `(updated_at DESC, id DESC)`. The id
  tie-break uses bytewise `C` collation in SQL and code-unit comparison in the
  in-memory store, so equal update timestamps remain deterministic across
  locales and stores.
- The shared `@pactum/domain` cursor contract (`encodePactCursor` /
  `decodePactCursor`) carries `{ v: 1, time, id }`; legacy unversioned
  `{ time, id }` cursors are accepted. Malformed tokens, unsupported versions,
  invalid times, and invalid ids return `400 INVALID_CURSOR`.
- Existing draft IDs come from `crypto.randomUUID()`. A UUID that starts with a
  digit is not a canonical `@pactum/domain` pact id, so the inbox cursor codec
  wraps UUID ids as `uuid:<uuid>` on encode and unwraps/validates them on decode.
  Arbitrary `uuid:...` values are rejected.
- Keyset pagination is stable under concurrent reads and inserts newer than a
  cursor: replaying the same cursor returns the same slice, and a newly inserted
  newer pact appears on the first page rather than shifting later pages. A pact
  whose `updated_at` changes between requests moves according to the keyset
  ordering, which is the standard keyset contract; clients that need a frozen
  snapshot should treat the page sequence as a point-in-time view.
- `PostgresPactStore` uses the `(updated_at, id) < (cursor_time, cursor_id)`
  tuple predicate and `ORDER BY updated_at DESC, id COLLATE "C" DESC`.
  Migration [`017_pact_inbox_indexes.sql`](../../backend/src/db/migrations/017_pact_inbox_indexes.sql)
  adds `(role address, updated_at DESC, id COLLATE "C" DESC)` indexes for
  `seller`, `buyer`, and `resolver`.

## Projection boundary (PACT-069 / PACT-073 prerequisite)

The pacts table owns agreement lifecycle status only (`draft`, `accepted`,
`frozen`, `cancelled`). Payment/funding state owned by PACT-069 and delivery
work state owned by PACT-073 are not persisted in that table yet. The inbox
therefore projects `paymentStatus` and `workStatus` through the injectable
`PactInboxProjectionProvider` interface rather than inventing durable state.

The conservative default projection is:

| Pact record status | Default `paymentStatus` | Default `workStatus` |
| --- | --- | --- |
| `draft` | `draft` | `no_delivery` |
| `accepted` | `awaiting_funding` | `no_delivery` |
| `frozen` | `awaiting_funding` | `no_delivery` |
| `cancelled` | `cancelled` | `no_delivery` |

These values align with the existing `ruleContext` action rules. When the
PACT-069 payment schema / PACT-073 escrow projector land, wire them into
`PactsRouterOptions.inboxProjectionProvider`; no inbox query rewrite is
required. Invalid provider values or provider exceptions fail closed with
`503 INBOX_PROJECTION_UNAVAILABLE` and a generic message; provider internals are
not returned to callers or logs.

Projection filters (`payment_status` / `work_status`) evaluate the provider over
the authenticated, keyset-ordered records and then apply the page limit.
Adding a persisted projection index is a follow-up owned by the payment/work
state schemas, not this migration.

## As-of ledger and data freshness

`PactsRouterOptions.inboxAsOfProvider` supplies the ledger snapshot. Production
wiring in `backend/src/index.ts` uses `createIndexerPactInboxAsOfProvider` over
`PostgresIndexerStore.getCheckpoint()` and `getLedger(sequence)`:

- `as_of` contains `ledger_sequence`, `ledger_hash`, `ledger_closed_at`, and
  `observed_at` (the response observation time).
- `freshness.status` is `fresh` when
  `observed_at - ledger_closed_at <= max_age_seconds`, `stale` when older, and
  `unknown` when no checkpoint or ledger timestamp is available. Unknown
  freshness carries `age_seconds: null` and never claims freshness.
- `max_age_seconds` is configured by
  `PACT_INBOX_FRESHNESS_MAX_AGE_SECONDS` (default `60`).
- A malformed snapshot (for example a non-positive sequence, missing hash when
  a sequence exists, or unparsable timestamp) or provider exception fails closed
  with `503 INBOX_FRESHNESS_UNAVAILABLE`, not a fake fresh or empty result.
- Reads are idempotent and safe to retry: after a transient projection/freshness
  outage, the same request succeeds once the provider recovers.

## Error responses

| Status | `error` | When |
| --- | --- | --- |
| `400` | `BAD_REQUEST` | Malformed/unknown/duplicate query parameter or invalid limit. |
| `400` | `INVALID_CURSOR` | Malformed token, unsupported cursor version, invalid time, or invalid/wrapped id. |
| `401` | `UNAUTHORIZED` | Missing, invalid, revoked, or expired session bearer token. |
| `503` | `INBOX_PROJECTION_UNAVAILABLE` | Injected payment/work projection failed or returned a non-canonical state. |
| `503` | `INBOX_FRESHNESS_UNAVAILABLE` | Ledger checkpoint/ledger freshness metadata failed or was malformed. |
| `500` | `INTERNAL_ERROR` | Unexpected store failure; generic message with no agreement terms or provider detail. |

## Deterministic test coverage

`backend/src/routes/pacts/inbox.test.ts` covers authorization and cross-account
isolation, linked-address scoping, role/payment/work filter combinations,
malformed inputs, legacy UUID cursor round-trips, equal-timestamp tie-breaks,
concurrent cursor replay, newer inserts between pages, projection/freshness
failure and recovery, legacy bare-request compatibility, and Postgres SQL
predicate construction. All records and values are synthetic fixtures; no keys
or private agreement data are included.
