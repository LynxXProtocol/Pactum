# @pactum/domain

Versioned API, DTO, event-envelope and error compatibility contracts for Pactum
Payment Pacts. This package implements PACT-009 ([#393](https://github.com/LynxXProtocol/Pactum/issues/393)).

The package is platform-neutral (no network, database, wallet or filesystem
assumptions). It exports pure types, validators, adapters and deterministic
fixtures that backend, frontend, SDK and indexer consumers share.

## Contract version

`PACT_CONTRACT_VERSION = 'pact-009.v1'` covers:

- **Pact DTOs** (`PactDtoV1`): IDs, unix timestamps and amounts are canonical
  decimal strings. `toPactDtoV1` converts legacy numeric payloads and
  `toLegacyCommitment` maps losslessly-representable DTOs back.
- **List/cursor responses** (`PactListResponseV1`): `next_cursor`, `limit`,
  `has_more`, `filter` plus a versioned base64url cursor. Legacy `{ time, id }`
  cursors still decode.
- **Event envelopes** (`PactEventEnvelopeV1`): every legacy short Soroban topic
  maps to a stable dotted event type. Unknown topics fail closed.
- **Error envelopes** (`PactErrorEnvelopeV1`): registry error discriminants
  1..47 map to stable string codes; details are sanitized to primitives and
  sensitive keys are dropped.

Additive optional fields stay in `pact-009.v1`. Breaking changes need a new
contract version and unknown versions fail closed with
`UNSUPPORTED_CONTRACT_VERSION`.

## Fixtures

`LIFECYCLE_FIXTURES` has one synthetic DTO per canonical state (`pending`,
`active`, `fulfilled`, `late`, `breached`, `disputed`, `refunded`, `cancelled`).
`CURSOR_RESPONSE_FIXTURES` covers first, last, empty and filtered pages.
`EVENT_ENVELOPE_FIXTURES` covers every event type and `ERROR_ENVELOPE_FIXTURES`
covers common API and contract failures. All data is synthetic; no secrets or
private agreement data are present.

## Commands

```bash
npm ci
npm run typecheck
npm test
npm run build
```

See [`docs/api-event-compatibility.md`](../../docs/api-event-compatibility.md)
for the complete specification and examples.
