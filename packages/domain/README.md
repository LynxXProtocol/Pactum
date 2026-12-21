# `@pactum/domain`

Shared amount, identifier, versioned API/event/error, and payment lifecycle compatibility primitives for Pactum payment boundaries (PACT-009 / issue #393 and PACT-015 / issue #398).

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

## Payment lifecycle (PACT-015 / issue #398)

`PACT_PAYMENT_LIFECYCLE_VERSION = 'pact-015.v1'` gives payment its own vocabulary, independent of work lifecycle and reputation. The additive optional `payment_lifecycle` DTO field can explicitly report `state: null` when no authoritative payment adapter is available. Existing legacy adapters do not infer payment from completion/outcome status. The state set and transition/error fixtures share PACT-031's funding state vocabulary; PACT-031 remains the execution authority and must keep its state machine aligned. The transition evaluator checks only state-graph compatibility and does not authorize an actor, wallet, browser, or settlement action. Unknown versions and states fail closed.

## Fixtures

`LIFECYCLE_FIXTURES` has one synthetic DTO per canonical work state. PACT-015 exposes exhaustive payment transition pair fixtures and unsupported-version/state errors. `CURSOR_RESPONSE_FIXTURES` covers first, last, empty and filtered pages. `EVENT_ENVELOPE_FIXTURES` covers every event type and `ERROR_ENVELOPE_FIXTURES` covers common API and contract failures. All data is synthetic.

## Commands

```bash
npm run typecheck
npm test
npm run build
```
