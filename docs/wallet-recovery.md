# Wallet Authority, Second-Device Enrollment & Recovery (PACT-057)

> Goal: **Prevent a single lost credential permanently stranding users.**
> An account keeps ≥1 active credential at all times; a lost or tampered device
> can be revoked; a genuinely lost device can be recovered by a surviving one;
> and a **revoked credential can never authorize a subsequent protected action**.

Primary module: [`packages/wallet/`](../packages/wallet) (`@pactum/wallet`).
Frontend wiring: [`frontend/src/lib/walletAuthority.ts`](../frontend/src/lib/walletAuthority.ts),
[`frontend/src/context/WalletContext.tsx`](../frontend/src/context/WalletContext.tsx),
[`frontend/src/lib/sorobanTxHelpers.ts`](../frontend/src/lib/sorobanTxHelpers.ts),
[`frontend/src/components/DeviceAuthorityPanel.tsx`](../frontend/src/components/DeviceAuthorityPanel.tsx).

---

## 1. Scope

**In scope**

- A reviewed enrollment/recovery flow with **visible authority changes**.
- Proof that a **revoked credential cannot authorize** any subsequent protected
  action (protected actions, further enrollment, further revocation, recovery).

**Out of scope**

- The concrete WebAuthn/authenticator implementation (owned by **PACT-056**).
- The on-chain authority-registry contract (owned by **PACT-056**).
- Any unrelated application, protocol, CI, or infrastructure change.

This deliverable integrates with PACT-056 through **two agreed interfaces**
(below) and ships deterministic fixtures for both. It does **not** replace
PACT-056's ownership boundary.

---

## 2. Model

An **account** is a Stellar address (`G...`). Authority over it is a **set of
credentials**, each an Ed25519 key held by a passkey/authenticator. Credentials
carry a lifecycle status; **only `active` credentials may authorize**.

```
AccountAuthority
├─ account              : G... (Stellar Ed25519 public key)
├─ credentials[]        : { id, publicKey, role, label, status, enrolledAtVersion, revokedAtVersion }
├─ authorityVersion     : +1 per applied change (optimistic-concurrency token)
├─ lastOperationNonce   : strictly increasing (anti-replay)
├─ recoveryThreshold    : active credentials required to recover (default 1)
├─ appliedOperations{}  : operationId -> OperationReceipt (idempotency cache)
└─ auditLog[]           : append-only, hash-chained AuthorityChangeEvent[]
```

## 3. Two-phase protocol

Every mutation is **prepare → submit**:

| Phase | Method | Effect |
|-------|--------|--------|
| 1 (read-only) | `prepareEnrollment` / `prepareRevocation` / `prepareRecovery` / `prepareProtectedAction` | Mint a challenge bound to `(account, operation, operationId, nonce, authorityVersion, proof-role, payloadHash)` |
| 2 (enforcement) | `submitEnrollment` / `submitRevocation` / `submitRecovery` / `submitProtectedAction` | Re-load state, reject stale/replayed/revoked, verify signatures, then mutate |

Orchestrators (`enroll`, `revoke`, `recover`, `authorizeProtectedAction`) drive the
provider through both phases in one call for UI convenience; they delegate to the
exact same enforcement code.

### The enforcement boundary

`AuthorityStore` is the **single** place authority is checked
([`packages/wallet/src/authority.ts`](../packages/wallet/src/authority.ts)).
All mutations run inside a promise queue (`runExclusive`), so concurrent submits
serialize and produce a deterministic outcome. `assertActiveAuthorizer` is the one
function that decides whether a credential may authorize — for **every** operation,
including protected on-chain actions.

## 4. Invariants

| # | Invariant | Enforced by |
|---|-----------|-------------|
| **I1** | An enrolled account always retains **≥1 active credential**. | `commitChange` (belt-and-braces) + `LAST_CREDENTIAL` guard at the enforcement boundary |
| **I2** | A **revoked** credential can never authorize anything. | `assertActiveAuthorizer` |
| **I3** | `authorityVersion` increases by **exactly 1** per applied change. | `commitChange` |
| **I4** | `lastOperationNonce` is **strictly increasing**; equal/lower ⇒ replay. | `guardMutation` |
| **I5** | Applying the same `operationId` twice is a **no-op** returning the first result. | `guardMutation` / `replayIfApplied` |
| **I6** | The audit log is a **gap-free, hash-chained** sequence; edits are detectable. | `commitChange` + `verifyAuditChain` |

## 5. Threat model

The chain, the provider, and the persisted store are treated as **adversarial and
fallible**.

| Threat | Mitigation |
|--------|-----------|
| Replay of an old signed payload | Challenge binds `nonce`; `nonce ≤ lastOperationNonce` ⇒ `REPLAY_DETECTED` |
| Cross-role signature reuse (possession vs authorization vs action) | Distinct `proof` role encoded in challenge text ⇒ `CHALLENGE_MISMATCH` |
| Tampering with the requested intent after challenge issuance | Challenge re-derived from state; mismatch ⇒ `CHALLENGE_MISMATCH` |
| Concurrent change races a challenge | Challenge binds `authorityVersion`; mismatch ⇒ `STALE_CHALLENGE` |
| Revoked device keeps a valid key and tries to sign | `assertActiveAuthorizer` ⇒ `REVOKED_CREDENTIAL` (signature is irrelevant) |
| Duplicate submission (network retry, double-click) | `operationId` receipt cache ⇒ idempotent replay, no second mutation |
| Provider outage mid-operation | Nothing is mutated before provider success; retry is safe |
| Registry outage mid-operation | Local change is **persisted before** anchoring; retry converges via `syncPendingChanges` |
| Silent edit of the local audit log | Hash chain ⇒ `verifyAuditChain().intact === false` with `firstBrokenSeq` |
| Account stranding via last-credential revocation | `LAST_CREDENTIAL` refusal + invariant I1 |

### Secret handling

- Only **public** material is persisted: credential ids, public keys, audit events.
- Keypairs live **in memory** inside the provider for the lifetime of the process,
  exactly like a hardware authenticator — never written to storage.
- The persisted-state test asserts the secret key is **never** present in
  serialized state (see `tests/audit-integrity.test.ts`).

## 6. PACT-056 integration seam

### 6.1 `PasskeyProvider` (authenticator)

[`packages/wallet/src/provider.ts`](../packages/wallet/src/provider.ts)

```ts
interface PasskeyProvider {
  readonly kind: string;                       // diagnostic label, no secrets
  enroll(req: { account; label; role; seed? }): Promise<{ credentialId; publicKey; role; label }>;
  assert(req: { credentialId; challenge: Uint8Array }): Promise<SignedChallenge>;
}
```

Mirrors WebAuthn: `enroll` ~ `navigator.credentials.create()`,
`assert` ~ `navigator.credentials.get()`. The shipped
`DeterministicPasskeyProvider` is a **documented stand-in** (fixture), not a
security boundary. Swapping in the real PACT-056 provider must not change any
caller of `AuthorityStore`.

### 6.2 `AuthorityChainAdapter` (registry)

[`packages/wallet/src/chain.ts`](../packages/wallet/src/chain.ts)

```ts
interface AuthorityChainAdapter {
  readonly kind: string;
  submitAuthorityChange(event: AuthorityChangeEvent): Promise<{ txHash; ledger }>;
}
```

Contract requirements encoded for the PACT-056 owner:
1. `submitAuthorityChange` **must be idempotent** on `event.operationId`.
2. A revoked credential **must not** be accepted as an authorizer — the registry
   re-derives authority from its own state, never from the request body.
3. The registry's `authorityVersion` **must equal** the version the event was
   minted against (optimistic concurrency), or the anchor is rejected.

### 6.3 Soroban ABI (agreed interface)

[`packages/wallet/src/soroban.ts`](../packages/wallet/src/soroban.ts) —

```
enroll_credential(account: Address, credential_id: Bytes, public_key: Bytes,
                  role: Symbol, authority_version: u32, operation_id: Bytes)
revoke_credential(account: Address, credential_id: Bytes,
                  authority_version: u32, operation_id: Bytes)
recover_authority(account: Address, lost_credential_ids: Vec<Bytes>,
                  new_credential_id: Bytes, new_public_key: Bytes,
                  authority_version: u32, operation_id: Bytes)
```

Because PACT-056 is not yet landed, these calls go to the **documented
deterministic fixture** (`FixtureAuthorityChain`). No security, provider, or
schema decision is bypassed.

## 7. Failure, retry & recovery semantics

- **Provider outage** → the operation throws `PROVIDER_UNAVAILABLE`; no state is
  mutated; a later retry with the same `operationId` is safe.
- **Registry/anchoring failure** → the local change is already applied and
  persisted; the result carries `chainTxHash: null` and a `chainError`. The change
  is **not** lost. `syncPendingChanges(account)` re-attempts anchoring for every
  receipt whose `chainTxHash` is still `null`, and is idempotent (already-anchored
  operations short-circuit), returning
  `{ attempted, anchored, stillPending, errors }`.
- **Recovery** = revoke every credential marked lost + enroll a replacement, in a
  single atomic change, authorized by a surviving credential that satisfies
  `recoveryThreshold`. Marking a lost credential as the authorizer is refused
  (`UNAUTHORIZED`).
- **Error precedence** — the authorizer is validated with `assertActiveAuthorizer`
  *before* any **effect-dependent** guard (the anti-stranding `LAST_CREDENTIAL`
  rule and the surviving-threshold check). A revoked or unknown authorizer therefore
  always surfaces as `REVOKED_CREDENTIAL` / `UNKNOWN_CREDENTIAL`, never masked by an
  effect-dependent error. `prepare*` binds the effect into the challenge but does
  not enforce it; the effect is enforced only in `apply*`, the single enforcement
  boundary. Covered by `tests/revocation-enforcement.test.ts`.

## 8. Compatibility & versioning

- **Additive & new**: `packages/wallet/` is a new workspace package; the frontend
  imports it via a source alias (`frontend/vite.config.ts`,
  `frontend/tsconfig.app.json`), so no separate build step is required.
- **`WalletContextType` is extended additively** (authority, recoveryReadiness,
  authorityChanges, authorityError, refreshAuthority, enrollDevice, revokeDevice,
  recoverAccount). Existing members are unchanged; existing callers keep working.
- **Persistence key**: `pactum.authority.v1` (public data only). The `.v1` suffix
  versions the on-disk shape; a future schema change ships as `.v2`.
- **Contract ABI**: the encoders in `soroban.ts` are the only place PACT-057
  depends on the registry's shape; a registry ABI change is localized there.

## 9. Observability & diagnosability

- Every rejection is an `AuthorityError` with a machine-readable `code`
  (see [`errors.ts`](../packages/wallet/src/errors.ts)) and a message that never
  contains private data or signing material.
- The UI surfaces `{ code, message }` and the human-readable audit trail.
- `verifyAuditChain(account)` returns `{ intact, length, firstBrokenSeq }` for
  operators to detect tampering without exposing secrets.

## 10. Validation

Command (from the package directory):

```bash
cd packages/wallet
npm install
npm test          # vitest run
npm run typecheck # tsc --noEmit
npm run build     # tsup (ESM+CJS+dts)
```

Fixtures are **deterministic**, so no live network is required to run the suite.
They model the pinned public Stellar testnet artifacts at the boundary:

| Fixture | File | Determinism |
|---------|------|-------------|
| Accounts | `tests/helpers.ts` → `Keypair.random()` (valid `G...` StrKey) | per-run, real Ed25519 keys |
| Passkey provider | `DeterministicPasskeyProvider` (seed → `sha256('PACTUM-PASSKEY-FIXTURE:'+seed)`) | reproducible per seed |
| Registry anchor | `FixtureAuthorityChain` (`txHash = sha256Hex('PACTUM-AUTHORITY-ANCHOR:'+event.hash)`, ledger `1_000_000+`) | reproducible per event |
| Persistence | `InMemoryAuthorityPersistence` | deterministic |
| Clock | `createHarness` `now()` (tick += 1000) | deterministic timestamps |

Scenario coverage (all in `packages/wallet/tests/`):

| Scenario | Suite |
|----------|-------|
| Happy path (bootstrap, second device, revoke) | `authority-lifecycle.test.ts` |
| Revoked credential rejected everywhere (**acceptance**) | `revocation-enforcement.test.ts` |
| Duplicate submission, replay, stale, concurrency | `replay-and-idempotency.test.ts` |
| Malformed/tampered tx, cross-role reuse, payload swap | `tamper-resistance.test.ts` |
| Recovery, threshold, both-devices-lost | `recovery.test.ts` |
| Provider outage, anchor failure, partial funding/sync, retry | `failure-modes.test.ts` |
| Gap-free chain, tamper detection, no persisted secrets | `audit-integrity.test.ts` |
| Canonicalization, SHA-256 vectors, ScVal encoders | `crypto-and-soroban.test.ts` |

Reference values (stable, no network): SHA-256 of the empty string is
`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`; a fixture
anchor tx hash is `sha256Hex('PACTUM-AUTHORITY-ANCHOR:' + event.hash)`
(64 lowercase hex chars) — asserted in the suite.

## 11. Rollback / recovery steps

This change affects **authorization**, **persistence**, and **cryptography**, so:

1. **Code rollback** — revert the PR. `packages/wallet` is additive and the
   frontend wiring is additive; the app continues to function on the wallet layer
   it had before (Web3Auth / Freighter connections are untouched).
2. **Local state rollback** — authority state lives under the versioned key
   `pactum.authority.v1:<account>`. Removing that key resets the local view without
   touching the account's real Stellar keys.
3. **Anchoring** — pending anchors are recoverable at any time by calling
   `syncPendingChanges(account)`; a reverted client simply stops re-anchoring.
4. **No funds/keys at risk on rollback** — no private keys are ever persisted by
   this module; rolling back cannot strand funds.

## 12. Residual risks

- **Lost-then-found device**: a device marked lost during recovery is revoked
  on-chain; if it reappears it must be re-enrolled. This is intentional
  (revocation is monotonic) but requires an operator to re-enroll manually.
- **`recoveryThreshold > 1`** requires multiple survivors; an account that enrolls
  a single backup with threshold 2 is `at-risk` until a third device exists. The
  UI surfaces this via `RecoveryReadiness`.
- **Fixture provider** is not a security boundary. Until PACT-056 lands, the
  WebAuthn attestation/origin-binding story is not enforceable; this module only
  defines and exercises the seam it will plug into.
- **Registry idempotency** is a contract obligation documented for PACT-056; the
  fixture honours it, but the real contract must too (tested on the contract side).
