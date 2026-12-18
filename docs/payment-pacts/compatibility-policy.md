# Payment Pacts compatibility policy

**Policy version:** `payment-pacts.api.v1`
**Effective:** 2026-12-17
**Minimum deprecation notice:** 180 days

This page is the rulebook. The exact endpoint list is in [`endpoints.md`](endpoints.md)
and the exact state/error values are in [`status-mapping.md`](status-mapping.md).

## 1. Current gap and frozen baseline

Before this policy, the repository had no compatibility contract:

- `sdk/js/README.md` was empty, so SDK consumers had no stated stability guarantee.
- `docs/api-reference.md` and `docs/integration-guide.md` were empty, so the HTTP
  surface was only discoverable by reading route handlers.
- `@pactum/settlement` already had stable error codes and status values, and the
  backend already had legacy endpoints, but nothing said which parts could change.

The frozen baseline is the behavior observed in this tree on 2026-12-17:

- routes mounted in [`backend/src/index.ts`](../../backend/src/index.ts) and their
  handlers in `backend/src/routes/`;
- `@pactum/sdk` exports in [`sdk/js/src/index.ts`](../../sdk/js/src/index.ts);
- `@pactum/settlement` exports in
  [`packages/settlement/src/index.ts`](../../packages/settlement/src/index.ts),
  including `SettlementError` statuses and domain state strings;
- paid-history policy `pact-005.v1` in
  [`backend/src/reputation/paid-history`](../../backend/src/reputation/paid-history);
- deterministic fixtures referenced in [`fixtures/`](fixtures/).

## 2. Versioning

### 2.1 Three independent version axes

| Axis | Current value | Where it appears | When it changes |
| --- | --- | --- | --- |
| HTTP API major | `v1` | Path prefix `/api/v1/...`; `apiVersion` in the versioned DTO fixture | Only for a breaking HTTP change. A breaking change is served beside the old version for at least 180 days. |
| Policy version | `payment-pacts.api.v1`; paid history `pact-005.v1`; settlement policies `policyId@version` | `policyVersion` in paid-history summaries and the versioned DTO; `acceptedPolicyVersion` on a pact | Any semantic rule change. The old version keeps its meaning and implementation. |
| Lifecycle/action contract | `pact-002.v1` | Shared domain rule model and Payment Pact lifecycle documentation | Changes to action authorization or money outcomes require a new lifecycle contract version. |
| Package version | `@pactum/sdk@0.1.0`, `@pactum/settlement@0.1.0` | npm package version | Semver: additive minor/patch, breaking major. The 0.x packages still follow this policy. |

A settlement policy is pinned by `policyId` **and** `version`. Raising a policy to
version 4 must not change version 3's grace window, revision limit, asset list or
remedies for pacts that accepted version 3. A missing or mismatched accepted policy
fails closed with `POLICY_NOT_FOUND` or `POLICY_MISMATCH` (both HTTP 409).

### 2.2 Additive vs breaking changes

| Change | Classification | Allowed in `v1`? |
| --- | --- | --- |
| Add a new optional response field | Additive | Yes; old clients must ignore unknown fields. |
| Add a new endpoint | Additive | Yes, under `/api/v1/...` for new Payment Pacts routes. |
| Add a new optional request parameter with a safe default | Additive | Yes. |
| Add a new status or error value | Additive only if existing values keep their meaning **and** clients are documented to tolerate unknown values | Yes for `SettlementErrorCode`; for closed status enums, treat as breaking unless the client contract says to ignore unknowns. |
| Tighten validation and reject requests that used to succeed | Breaking | No; new major version. |
| Rename, remove or change the type of a field or parameter | Breaking | No; new major version. |
| Change a status string, numeric discriminant or HTTP status for an existing case | Breaking | No; new major version. |
| Change the meaning of an existing policy version | Breaking | No; bump the policy version. |
| Change an existing event name or payload shape | Breaking | No; new major version and a new event version field. |

Existing unversioned routes (`/commitments`, `/reputation`) are **legacy-compatible**
in `v1`: they keep their current paths, field names, field types, status strings and
HTTP status codes. They may gain optional fields only. A future breaking replacement
must be exposed under a new major path and the old route must remain readable for the
deprecation window.

Only the proofs routes currently have a `/api/v1` path:
`/api/v1/proofs/...`. The unversioned `/proofs/...` and `/api/proofs/...` paths are
legacy aliases of the same handlers.

PACT-002 publishes lifecycle and authorization rules as `pact-002.v1`, separate
from the frozen `pact-009.v1` DTO and legacy commitment contract. Under this
rule version, role changes are draft-only: an accepted pact's buyer, seller,
and resolver cannot be replaced. The pacts endpoint reports the established
`PACT_FROZEN` conflict. A dispute also requires a distinct designated resolver
before it can freeze funds; ordinary delivery/release and mutual cancellation
remain available without one.

### 2.3 DTO, amount, ID and event rules

These rules come from the agreed PACT-009 interface and are frozen in the
`versionedPaymentPactResponse` example in
[`fixtures/api-examples.json`](fixtures/api-examples.json):

- A versioned Payment Pacts DTO includes `apiVersion` and `policyVersion`.
- IDs and token base-unit amounts are **decimal strings** at the new Payment Pacts
  boundary (`pactId`, `amount`, `dueAt`, `deliveryRevision`). Clients must not coerce
  them to JavaScript `number`.
- Legacy endpoints keep their observed types until a major version: commitment IDs
  in `/commitments` are numbers, `due_at` is unix seconds as a number, and
  reputation timestamps are ISO-8601 strings. Do not silently change those types.
- Unknown response fields are ignored by clients. Quality claims such as ratings,
  reviews or free-text scores are not part of the paid-history contract and must not
  affect outcomes.
- Event envelopes for Payment Pacts must carry an explicit version field. Existing
  event types (`created`, `attested`, `disputed`, `resolved`) and their SDK callback
  payloads remain valid in `v1`.

## 3. Legacy read support

### 3.1 Frozen legacy read surfaces

| Surface | Shape that must stay readable | Empty / missing behavior |
| --- | --- | --- |
| `GET /commitments`, `GET /commitments/:id` | `issuer`, `counterparty`, `terms_hash`, `due_at`, `status`, `outcome`, `created_at`, `attested_at`; `status` is one of `Pending`, `Fulfilled`, `Late`, `Breached`, `Disputed` | List returns `200` with `items: []` and `next_cursor: null`; missing ID returns `404`. |
| `GET /commitments/:id/encrypted` | `ciphertext`, `issuer`, `counterparty`, `createdAt` | Missing commitment returns `404`. |
| `GET /commitments/export/:address` | CSV/PDF columns derived from the legacy commitment shape | Empty history returns a valid CSV/PDF with no rows. |
| `GET /reputation/:address` and `/api/reputation/:address` | `address`, `trustScore`, `totalCommitments`, `fulfilledCommitments`, `lateCommitments`, `breachedCommitments`, `fulfillmentRate`, `updatedAt` | No snapshot returns `404 {"error":"Reputation not found","address":"..."}`. |
| `GET /reputation/:address/trust-score` | `{ "address": "G...", "score": 0..100 }` | Archived entry returns `503` with `archived: true` and `restore_hint`; unconfigured Soroban returns `404` with configuration hint. |
| `GET /reputation/:address/history` | Array of `{ date, fulfilled, late, breached }` | Empty history returns `200 []`. |
| `GET /reputation/encrypted/:address` | `address`, `trustScore`, `fulfilledCount`, `lateCount`, `breachedCount`, `computedAt` | Missing state is an explicit error, not a zeroed trust score. |
| `/proofs/...` and `/api/proofs/...` | Same handlers and responses as `/api/v1/proofs/...` | Missing batch returns `404`; invalid input returns `400`. |
| `@pactum/sdk` `getCommitment`, `getReputation`, `isOverdue`, `getArbitrator`, `getArbitrators` | Current return shapes (`Commitment`, `Reputation`) and `CommitmentStatus` numeric values 0–4 | Errors keep their thrown messages; methods keep their signatures. |
| Contract `get_reputation` / `get_reputation_v2` and ZK trust score | Existing legacy counters and scores | Must not be presented as paid-history completion. |

### 3.2 Legacy read rules

1. **Legacy reads are supported, read-only compatibility surfaces.** They may add
   optional fields, but existing fields, meanings, types and status codes stay stable
   for `v1`.
2. **Never mix legacy counters into paid history.** The paid-history summary
   (`pact-005.v1`) counts only verified settlement evidence. A legacy attestation is
   the separate `legacy` category and is never a paid completion.
3. **Label legacy data as legacy.** New versioned DTOs carry `"legacy": false`; an
   adapter that projects legacy rows must carry `"legacy": true` and must not claim
   payment states that the legacy record cannot know (for example a refund cannot be
   inferred from legacy `Fulfilled`).
4. **No silent fallback.** If the new source is unavailable, a new Payment Pacts
   endpoint must fail explicitly (documented error status) rather than serve legacy
   counters as if they were paid-history results. Legacy endpoints keep their existing
   `500`/`503` behavior.
5. **Recovery is explicit and idempotent.** Retrying a read is safe. Retrying a write
   must use the documented idempotency key and must handle `409 REVISION_CONFLICT` by
   reloading `currentRevision` and retrying at `nextRevision`.

### 3.3 Empty and error behavior

- Empty history is not an error: legacy list/history endpoints return `200` with an
  empty collection, and paid history returns an ineligible summary with zero counts
  and both insufficiency reason codes (see the example in `api-examples.json`).
- A missing single resource is `404`.
- A dependency failure is `503` on legacy routes (`/commitments`, `/reputation`) and
  an explicit `5xx` on new routes; it must never look like empty history.
- A validation failure is `400`; a state/conflict rejection is `409`; an identity or
  role rejection is `403`; a malformed or unsupported asset/network is `422`. The full
  error-to-HTTP table is in [`status-mapping.md`](status-mapping.md).

## 4. Deprecation notices

### 4.1 Required notice

A deprecation starts only when all of these exist in the same pull request:

1. A `Deprecated` entry in [`CHANGELOG.md`](../../CHANGELOG.md) naming the surface,
   the replacement, the announcement date and the sunset date.
2. A notice banner at the top of the affected section in `docs/payment-pacts/` (or
   the relevant docs page) with the same dates and a migration example.
3. The replacement path or method already works and is documented.
4. The affected HTTP responses carry the notice headers where the endpoint is
   implemented in this repository:

```http
Deprecation: true
Sunset: Tue, 15 Jun 2027 00:00:00 GMT
Link: <https://github.com/LynxXProtocol/Pactum/blob/main/docs/payment-pacts/compatibility-policy.md>; rel="deprecation"
```

The `Sunset` date must be at least **180 days** after the announcement. The example
above is the exact earliest date for a notice announced on the policy effective date
2026-12-17; it is also stored in
[`fixtures/api-examples.json`](fixtures/api-examples.json).

### 4.2 Timeline

| Stage | Client behavior | Maintainer behavior |
| --- | --- | --- |
| `announced` (day 0) | Reads the notice; starts migrating. | Publishes CHANGELOG + docs + headers; replacement is live. |
| `deprecated` (day 0 → sunset) | Old and new surfaces both work. | Keeps old surface behavior-compatible; no new features on the old surface. |
| `sunset` (day ≥ 180) | Old surface may be removed or return a documented removal error. | Removes only after the published sunset date; records the removal in CHANGELOG. |

Emergency security fixes may shorten the window only with an explicit security
rationale in the pull request, a CHANGELOG entry and maintainer approval. That is an
exception, not the normal process.

### 4.3 Current deprecation status

As of 2026-12-17:

- No Payment Pacts endpoint has a scheduled sunset.
- `/api/v1/proofs/...` is the preferred path for new clients; `/proofs/...` and
  `/api/proofs/...` remain supported legacy aliases with no sunset date assigned.
- `/reputation/...` and `/api/reputation/...` are both supported; `/api/reputation`
  exists because an older placeholder lived there. It has no sunset date yet.
- Any future removal of these aliases must follow section 4.1 first.

## 5. Pull request checklist

- [ ] Does the change alter a frozen path, field, type, status string, discriminant,
      error code or policy meaning?
- [ ] If yes, is it in a new major version or a new policy version?
- [ ] Are legacy reads still supported and labeled legacy?
- [ ] Are empty, missing, error and retry behavior covered by an example or fixture?
- [ ] Were [`fixtures/compatibility-contract.json`](fixtures/compatibility-contract.json)
      and [`fixtures/api-examples.json`](fixtures/api-examples.json) updated?
- [ ] Were `CHANGELOG.md` and the affected docs updated?
- [ ] Did `packages/settlement` typecheck and tests pass?
