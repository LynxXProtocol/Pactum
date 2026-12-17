# Pactum API Reference

The versioned API and event compatibility contract is specified in
[`docs/api-event-compatibility.md`](./api-event-compatibility.md)
(contract version `pact-009.v1`, primary module `packages/domain`).

## Versioning

- API generation: `v1` (`api_version`)
- Contract schema: `pact-009.v1` (`contract_version`)
- Unknown `contract_version` values fail closed with
  `UNSUPPORTED_CONTRACT_VERSION`.

## Core endpoints

| Endpoint | Purpose | Versioned response |
|---|---|---|
| `GET /commitments` | List pacts with keyset cursor pagination | `PactListResponseV1` (`items`, `next_cursor`, `limit`, `has_more`, `filter`, `contract_version`, `api_version`) |
| `GET /commitments/:id` | Fetch one pact by string ID | `PactDtoV1` (string `id`, `due_at`, `amount_minor`) |
| `POST /commitments` | Create an optimistic pact | Legacy `{ id, status }` or versioned `PactDtoV1` |
| `GET /commitments/:id/encrypted` | Fetch opaque encrypted terms ciphertext | `{ ciphertext, issuer, counterparty, createdAt }` |
| `GET /reputation/:address` | Reputation summary | Legacy `Reputation` |
| `GET /api/v1/proofs/trust-score/:address` | State proof | `PactumStateProof` |

## Compatibility

- Existing numeric `Commitment` payloads remain accepted and returned.
- `packages/domain` exports `toPactDtoV1` / `toLegacyCommitment` adapters.
- Cursor responses accept versioned `{ v: 1, time, id }` tokens and legacy
  `{ time, id }` tokens.
- Event envelopes wrap unchanged Soroban topics; errors use stable string codes
  mapped from registry discriminants.
- Examples for every lifecycle state, cursor response, event type and error
  class are in `packages/domain/src/fixtures.ts`.
