# `@pactum/domain`

Shared amount, identifier, and versioned API/event/error compatibility primitives for Pactum payment boundaries (PACT-009 / issue #393).

## Amount and identifier primitives

Eliminates unsafe JavaScript `number` conversions (`Number(...)`, `parseFloat(...)`, IEEE-754 rounding) across the frontend, backend, SDK, and settlement layers:

- **On-chain IDs (`OnChainId`)**: canonical unsigned base-10 integer strings (`"0"` through `u64::MAX`).
- **Token base units (`BaseUnits`)**: canonical unsigned base-10 integer strings (up to `i128::MAX` by default, matching Soroban token amounts).

## Versioned contract (PACT-009)

`PACT_CONTRACT_VERSION = 'pact-009.v1'` covers:

- **Pact DTOs** (`PactDtoV1`): IDs, unix timestamps and amounts are canonical decimal strings.
- **List/cursor responses** (`PactListResponseV1`): `next_cursor`, `limit`, `has_more`, `filter` plus a versioned base64url cursor. Legacy `{ time, id }` cursors still decode.
- **Event envelopes** (`PactEventEnvelopeV1`): every legacy short Soroban topic maps to a stable dotted event type. Unknown topics fail closed.
- **Error envelopes** (`PactErrorEnvelopeV1`): registry error discriminants 1..47 map to stable string codes; details are sanitized to primitives and sensitive keys are dropped.

Additive optional fields stay in `pact-009.v1`. Breaking changes need a new contract version and unknown versions fail closed with `UNSUPPORTED_CONTRACT_VERSION`.

## Fixtures

`LIFECYCLE_FIXTURES` has one synthetic DTO per canonical state. `CURSOR_RESPONSE_FIXTURES` covers first, last, empty and filtered pages. `EVENT_ENVELOPE_FIXTURES` covers every event type and `ERROR_ENVELOPE_FIXTURES` covers common API and contract failures. All data is synthetic.

## Commands

```bash
npm run typecheck
npm test
npm run build
```