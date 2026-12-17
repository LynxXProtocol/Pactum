# Payment Pacts Authorization Regression Harness (`#477`)

Exercises real Soroban authorization (`CustomAccountInterface::__check_auth`) and cross-boundary payment invariants instead of relying solely on `env.mock_all_auths()`.

## Structure

- `Cargo.toml` & `src/lib.rs`:
  - `TestAccountContract`: real Soroban custom account contract enforcing signer verification and `signature_payload` replay protection.
  - `MaliciousCallbackContract`: adversarial cross-contract caller testing spoofed `mark_funded` callbacks on `PactBridgeContract` and unauthorized `resolve_dispute` callbacks on `RegistryContract`.
- `ts/fixtures.ts` & `ts/auth_regression.test.ts`:
  - Reusable adversarial buyer, seller, resolver, and outsider fixtures exercising `@pactum/domain` and `@pactum/settlement` boundary enforcement.

## Running

- Rust contract auth harness:
  `cargo test --manifest-path tests/payment-pacts/Cargo.toml`
- TypeScript boundary harness:
  `npx vitest run tests/payment-pacts/ts/auth_regression.test.ts`
