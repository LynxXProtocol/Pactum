# Private-claim compatibility and resource evidence (PACT-152 / #388)

The private-claim extension is an optional, fail-closed feature. This report
does not turn a synthetic benchmark into a device-support claim. The evaluator
in [`tests/payment-pacts/private-claim-compatibility.mjs`](../../tests/payment-pacts/private-claim-compatibility.mjs)
accepts captures from the target devices, records proving time, peak memory and
failure rate, and returns `activate` only when every activation criterion passes.

## Current result

The committed artifact is
[`tests/payment-pacts/artifacts/private-claim-compatibility.json`](../../tests/payment-pacts/artifacts/private-claim-compatibility.json).
It is currently **deferred**:

- the CI reference is a deterministic local-prover pipeline measurement, not a
  real-device Groth16 benchmark;
- Chromium desktop, iOS Safari and Android Chrome captures are explicitly
  `not-measured`;
- independent cryptography/privacy review is not recorded in this artifact.

The reference measurement records 100 preparation runs, a 3.2 ms p95, 1 MiB
peak measured allocation, and zero injected failures. Those values must not be
used as target-device performance claims.

## Activation criteria

The feature may be enabled only when all target devices have measured captures,
the independent review flag is recorded, and every capture meets:

| Criterion | Limit |
| --- | ---: |
| p95 proving time | 5,000 ms |
| peak memory | 128 MiB |
| failure rate | 5% |

If any criterion is absent or fails, the existing private-claim gate remains
disabled. The accessible fallback explains that no proof was generated and
leaves normal payment, commitment, delivery, and ordinary reputation flows
available; it never describes that fallback as satisfying the private claim.

## Reproduction

```bash
node --test tests/payment-pacts/private-claim-compatibility.test.mjs
node tests/payment-pacts/private-claim-compatibility.mjs \
  tests/payment-pacts/private-claim-compatibility-input.json \
  tests/payment-pacts/artifacts/private-claim-compatibility.json
```

The second command exits `1` while the evidence is deferred. That is
intentional: CI must not silently convert missing device evidence into an
activation decision. Supply real, privacy-safe captures to the input file and
rerun the evaluator after the prerequisites are complete.
