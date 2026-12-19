# Scoped testnet fee sponsorship

The backend exposes a testnet-only fee-bump endpoint at `POST /api/sponsorship`.
It accepts a signed Stellar transaction envelope and sponsors only one direct
contract invocation against the configured Pactum contract. The allowed
methods are `create_commitment`, `attest`, and `dispute`; the first address
argument must equal the transaction source.

```json
{
  "transactionXdr": "<base64 signed transaction envelope>"
}
```

The endpoint verifies the source signature, testnet network, transaction
sequence, expiry, operation, and fee ceilings before wrapping the unchanged
inner transaction in a fee-bump transaction. The response is `202 Accepted`
with `{ "innerHash", "transactionHash", "status": "pending" }` while Stellar
processes it. Poll `GET /api/sponsorship/{innerHash}` to resume status checks;
reposting the same signed envelope is idempotent and resubmits only the same
fee-bump transaction. A submission rejected by the network returns `422`.

Sponsorship is disabled unless `FEE_SPONSOR_PRIVATE_KEY` is configured on the
backend. The sponsor key is never returned to clients. Configure the
`FEE_SPONSOR_*` fee, expiry, and daily quota settings on the server; the fee
ceiling includes the fee-bump overhead. Apply the
backend database migrations before enabling it. This interface currently
assumes the existing registry contract interface in
`contracts/registry/src/lib.rs`; it does not sponsor asset transfers, contract
deployment, multi-operation transactions, or public-network transactions.
The PACT-004, PACT-030, and PACT-060 dependencies remain interface prerequisites;
this implementation relies on the current registry method signatures and does
not duplicate their ownership boundaries.
