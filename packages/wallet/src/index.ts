/**
 * `@pactum/wallet` — PACT-057.
 *
 * Passkey-backed account authority for Pactum: enrolling a second device,
 * revoking a lost/tampered credential, and recovering an account after a loss —
 * all with replay-safe, idempotent, auditable state transitions and a single
 * enforcement boundary that a revoked credential can never cross.
 *
 * See `docs/wallet-recovery.md` for the threat model, invariants, and the
 * PACT-056 integration seam.
 */
export * from './types';
export * from './errors';
export * from './crypto';
export * from './persistence';
export * from './provider';
export * from './chain';
export * from './authority';
export * from './soroban';

/** PACT-063 serialized Soroban submission and retry coordination. */
export * from './submission';

/** PACT-064 host-owned wallet session synchronization. */
export * from './session';

export * from './capabilities';
export * from './readiness';
export * from './signing';

/** PACT-060 persistent transaction attempt lifecycle and resume. */
export * from './attempts';
