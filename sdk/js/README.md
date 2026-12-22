# `@pactum/sdk`

TypeScript/JavaScript SDK for interacting with the Pactum Soroban registry contract (`PactumClient`) and verifying zero-trust state proofs.

## Typed payment contract bindings

The SDK generates checked call builders for the Registry methods it uses and
the PactBridge contract from `src/payments/contract-spec.json`. This snapshot
is explicitly a **source-interface fixture**, derived from the checked-in
Soroban Rust contract declarations. The repo currently has no compiled
Registry/PactBridge Wasm specs, and the escrow provider's callable ABI is
external to this repo. Accordingly, the generated PactBridge bindings cover
only bridge calls and provider metadata; they do not invent provider methods.

Regenerate or verify checked-in bindings:

```bash
npm --prefix sdk/js run bindings:generate
npm --prefix sdk/js run bindings:check
```

Once compiled contract Wasm specs are available, compare/regenerate this
snapshot from those authoritative specs before treating it as a Wasm-verified
ABI. Do not silently update the snapshot when Rust signatures or enum variants
change. The Registry's optional buyer-silence methods remain isolated in
`src/payments/optional-extension.ts` because they are not in the checked-in
Registry contract interface; the SDK reports unsupported deployed capabilities
explicitly.

## Payment Pacts HTTP API

For Payment Pacts delivery revisions, buyer approvals, deadline escalations, authentication (`X-Actor-Address`), idempotency (`Idempotency-Key`), and unified error/correlation-ID handling, see the generated, contract-validated examples in [`docs/payment-pacts/`](../../docs/payment-pacts/README.md) and the [Settlement Failure & Recovery Matrix](../../docs/payment-pacts/settlement-failure-recovery-matrix.md) for mapping `SettlementErrorCode` values to safe recovery actions and provider/resolver escalation rules.

## Paid history and public receipts

```ts
import { PaidHistoryClient, PaidHistoryError } from '@pactum/sdk';

const history = new PaidHistoryClient('https://api.example.org');
const profile = await history.getPaidHistory(stellarAccount);
const receipt = await history.getPublicReceipt(consentedReceiptToken);
```

The client validates the v1 response, preserves exact identifiers and omits
credentials for public reads. A receipt records a settlement outcome and does
not establish work quality. Receipt links require the public receipt API and
trusted settlement evidence. Handle `PaidHistoryError.code` for invalid
requests, private responses, missing or revoked links, unavailable services,
and incompatible responses. Existing `PactumClient` reputation methods remain
available with their existing behavior.

### Runnable read-only reputation integration example (`#384`)

`sdk/js/src/payments/reputation-example.ts` exports `inspectPaidHistoryForConsumer`
and `inspectPublicReceiptForConsumer`, requiring consumers to inspect both
`evidenceType` and `sampleSize` across `fresh`, `private`, `unknown`,
`insufficient_sample`, and `unavailable` states. Run the zero-key fixture example:

```bash
node sdk/js/examples/read-only-reputation.mjs
node --test sdk/js/tests/reputation-integration-example.test.mjs
```
