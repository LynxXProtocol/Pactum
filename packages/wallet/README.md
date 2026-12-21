# @pactum/wallet

Shared wallet capability and signing-intent contracts for Pactum. Browser and
dependency agnostic: callers inject the provider signer, transaction
fingerprint, and signature verifier.

This package implements PACT-065
([#425](https://github.com/LynxXProtocol/Pactum/issues/425)),
_Integrate hardware and mobile signing fallbacks_.

## Why it exists

Before this change, only Freighter and the local Web3Auth key were wired into
`sorobanTxHelpers.ts` / `soroban.ts`. Albedo connected successfully but fell
through to the Freighter signing branch, Ledger did not verify that the device
still held the connected signer, and mobile browsers had no explanation or
safe path when a desktop extension or hardware transport was unavailable.

## What it does

- **Capability matrix.** One explicit source of truth for `transaction`,
  `authEntry`, and `message` signing per provider:
  - Freighter: transaction, auth entry, message.
  - Albedo: transaction, message (web wallet, works on mobile browsers).
  - Ledger: transaction (WebUSB/WebBluetooth hardware path).
  - Web3Auth: transaction (embedded social-login key).
- **Explicit fallbacks.** `explainWalletMethod()` and
  `getSigningFallbacks()` return concrete next steps and other providers that
  support the method in the current environment. Pactum never switches signer
  identity automatically; choosing a fallback requires an explicit reconnect.
- **Offline-friendly diagnostics.** Unsupported auth/message methods, missing
  mobile transports, and missing Freighter extensions return a stable code,
  user-facing message, and action list instead of a dead end.
- **Fail-closed signing guard.** `WalletSigningGuard` verifies:
  1. the network passphrase matches Pactum's expected network;
  2. the unsigned transaction's canonical hash equals the hash displayed to the
     user before the wallet prompt;
  3. the provider returns a signed transaction from the connected signer;
  4. the signed transaction keeps the same canonical hash and has a valid
     signature.
- **Retry, resume, duplicate and stale handling.**
  - User rejection leaves the same intent retryable.
  - A duplicate call for an already verified intent reuses the signature
    without prompting again.
  - Concurrent duplicate prompts are rejected with `DUPLICATE_SIGNING`.
  - Reusing an intent id for a different transaction/signer/provider, or
    retrying after a verification failure, fails closed with
    `STALE_TRANSACTION`.
- **Redacted errors.** `WalletSigningError.toJSON()` exposes codes, public
  hashes, booleans and counts only. No private keys, seed phrases, signed
  payloads, or agreement contents are included.

## Provider interface assumptions

Provider adapters are injected through `SigningDependencies`. The browser
adapters in `frontend/src/lib/walletSigning.ts` wrap:

- `@stellar/freighter-api` v6 `signTransaction` (returns `signedTxXdr`);
- `@albedo-link/intent` v0.13 `tx({ xdr, pubkey, network: 'testnet', submit: false })`
  (returns `signed_envelope_xdr`);
- `@ledgerhq/hw-app-str` v7 through `frontend/src/lib/wallet-adapters/ledger-adapter.ts`
  (device public key must still match the connected signer);
- the in-memory Web3Auth Stellar keypair.

Dependency boundaries not duplicated here:

- **PACT-053** owns the unified wallet adapter / Wallets Kit integration. This
  package consumes its provider ids and capability shape; if that work lands
  with different ids, map them at the adapter boundary.
- **PACT-058** owns the bounded transaction explanation model. Callers pass
  its canonical hash as `canonicalHash`; this package only enforces equality
  before and after signing.
- **PACT-060** is implemented in `src/attempts.ts` (persistent attempt
  lifecycle and resume). Separately, this package keeps an in-memory signing
  guard per page session and never persists signed envelopes.

## PACT-060 transaction attempt lifecycle and resume

`TransactionAttemptTracker` tracks one intent through
`prepared -> signing -> submitting -> confirmed | failed | unknown`. It persists
only allow-listed public coordination metadata (intent id, provider, signer
address, network passphrase, asset, canonical intent hash, status, counts,
transaction hash and ledger) through `AttemptPersistence`.
`LocalStorageAttemptPersistence` survives a tab close without storing signed or
unsigned XDR, terms, evidence, seeds, or keys.

- `startAttempt` rejects unsupported networks/assets/providers and fails closed
  when the prepared transaction hash differs from the displayed intent hash.
- `beginSubmission` allows one submission per attempt; a duplicate start fails
  with `DUPLICATE_SUBMISSION`. `prepareRetry` is the only explicit retry path,
  and only for a failed attempt with no transaction hash.
- `resumeAttempt` / `resumeAll` accept a **read-only** canonical status checker.
  They never sign, rebuild, or submit a transaction. Confirmed and failed
  attempts update from canonical status; pending stays submitting; a missing
  canonical result for an ambiguous submission becomes `unknown` and is never
  retried automatically. Unavailable or malformed status checks fail closed as
  `unknown`/`STATUS_UNAVAILABLE` or `MALFORMED_CANONICAL_STATUS`.
- Old unresolved attempts are flagged `stale` when resumed after the policy's
  `staleAfterMs` window.

Callers must supply the real chain/indexer status adapter. The repository has no
live canonical status adapter in this package; tests use deterministic status
fixtures and assert that no submission callback exists on resume.

## PACT-063 sequence-aware submission coordination

`submitWithSequenceReconciliation` serializes submissions by source account across
coordinator instances in the current JavaScript process. Its injected adapter
fetches the latest sequence, rebuilds a Soroban simulation, obtains approval
for the simulation's canonical economic-intent hash, signs, and submits. Only
sequence-contention and expired-simulation errors are retryable. Every retry
fetches a fresh sequence and rebuilds; if the rebuilt economic-intent hash
changes, the approval callback runs again before signing. Signed envelopes are
never cached or replayed by the coordinator.

The adapter is deliberately chain/provider agnostic. Frontend Soroban RPC
integration must supply its sequence, simulation-expiry, conflict-classification,
transaction explanation/approval, signing, and submission adapters.

## Tests

```bash
cd packages/wallet
npm test
```

Tests use deterministic fixtures and a fake signer/verifier; no network,
wallet, or secret material is needed. The frontend integration test
(`frontend/src/lib/walletSigning.test.ts`) exercises real Stellar XDR hashing
and Ed25519 signature verification with a deterministic test keypair derived
in test code.
