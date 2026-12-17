/**
 * Frontend authority service (PACT-057).
 *
 * Thin, browser-facing wrapper over `@pactum/wallet`'s `AuthorityStore`. It owns
 * the two environment seams and nothing else:
 *
 *   - persistence: `localStorage` (public data only — never key material), and
 *   - provider: the deterministic passkey fixture.
 *
 * The provider is a *documented stand-in* until PACT-056 ("reviewed credential
 * provider integration") ships the real WebAuthn authenticator; swapping it in
 * does not change any caller here or in the store. See docs/wallet-recovery.md.
 *
 * The service also owns nonce / operation-id generation so callers cannot reuse a
 * nonce, and re-emits every applied authority change so the UI can show it.
 */
import {
  AuthorityError,
  AuthorityStore,
  DeterministicPasskeyProvider,
  LocalStorageAuthorityPersistence,
  isAuthorityError,
} from '@pactum/wallet';
import type {
  AccountAuthority,
  AuthorityChangeEvent,
  AuthorityErrorCode,
  AuthorityOperationResult,
  ProtectedActionGrant,
  RecoveryReadiness,
} from '@pactum/wallet';

const AUTHORITY_PREFIX = 'pactum.authority.v1';

const provider = new DeterministicPasskeyProvider();
const persistence = new LocalStorageAuthorityPersistence({ prefix: AUTHORITY_PREFIX });
const store = new AuthorityStore({ provider, persistence });

export type AuthorityChangeListener = (change: AuthorityChangeEvent) => void;

const listeners = new Set<AuthorityChangeListener>();

function emitChange(change: AuthorityChangeEvent): void {
  for (const listener of listeners) listener(change);
}

function withEmit(result: AuthorityOperationResult): AuthorityOperationResult {
  // An idempotent replay produced no new change, so there is nothing to announce.
  if (!result.idempotentReplay) emitChange(result.change);
  return result;
}

/** Subscribe to applied authority changes; returns an unsubscribe function. */
export function subscribeAuthorityChanges(listener: AuthorityChangeListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function newOperationId(): string {
  const c = globalThis.crypto;
  if (c && 'randomUUID' in c) return c.randomUUID();
  return `op-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function nextNonce(account: string): Promise<number> {
  const authority = await store.getAuthority(account);
  return authority.lastOperationNonce + 1;
}

export interface AuthoritySnapshot {
  account: string;
  authority: AccountAuthority;
  readiness: RecoveryReadiness;
}

export async function loadAuthoritySnapshot(account: string): Promise<AuthoritySnapshot> {
  const [authority, readiness] = await Promise.all([
    store.getAuthority(account),
    store.getRecoveryReadiness(account),
  ]);
  return { account, authority, readiness };
}

/** Enrolls the very first credential for an account (bootstrap). */
export async function enrollPrimaryDevice(
  account: string,
  label: string,
): Promise<AuthorityOperationResult> {
  return withEmit(
    await store.enroll({
      account,
      operationId: newOperationId(),
      nonce: await nextNonce(account),
      label,
      role: 'primary',
    }),
  );
}

/** Enrolls an additional device, authorized by an existing active credential. */
export async function enrollSecondDevice(
  account: string,
  label: string,
  authorizerCredentialId: string,
): Promise<AuthorityOperationResult> {
  return withEmit(
    await store.enroll({
      account,
      operationId: newOperationId(),
      nonce: await nextNonce(account),
      label,
      role: 'backup',
      authorizerCredentialId,
    }),
  );
}

/** Revokes a single credential; another active credential must authorize it. */
export async function revokeDevice(
  account: string,
  credentialId: string,
  authorizerCredentialId: string,
): Promise<AuthorityOperationResult> {
  return withEmit(
    await store.revoke({
      account,
      operationId: newOperationId(),
      nonce: await nextNonce(account),
      credentialId,
      authorizerCredentialId,
    }),
  );
}

/** Recovery: revoke lost credentials and enroll a replacement, authorized by a survivor. */
export async function recoverAccount(
  account: string,
  lostCredentialIds: string[],
  label: string,
  survivorCredentialId: string,
): Promise<AuthorityOperationResult> {
  return withEmit(
    await store.recover({
      account,
      operationId: newOperationId(),
      nonce: await nextNonce(account),
      lostCredentialIds,
      label,
      survivorCredentialId,
    }),
  );
}

/**
 * Obtain a grant proving an active credential authorizes `action` over `payload`.
 * A revoked or missing credential cannot obtain a grant, so callers that gate
 * signing on this never reach the signing/submission path.
 */
export async function authorizeProtectedAction(
  account: string,
  action: string,
  payload: unknown,
  credentialId?: string,
): Promise<ProtectedActionGrant> {
  const authority = await store.getAuthority(account);
  const active = authority.credentials.filter((c) => c.status === 'active');
  const signer = credentialId ?? active[0]?.id;
  if (!signer) {
    throw new AuthorityError(
      'INSUFFICIENT_AUTHORITY',
      'No active credential can authorize this action.',
    );
  }
  return store.authorizeProtectedAction(
    { account, operationId: newOperationId(), nonce: await nextNonce(account), action, payload },
    signer,
  );
}

/**
 * Fixture-only: simulate the physical loss of a device. The real provider loses
 * the key when the hardware is gone; this lets the UI/tests exercise recovery.
 */
export function markDeviceLost(credentialId: string): void {
  provider.markLost(credentialId);
}

/** Normalise any authority failure into a loggable { code, message } pair. */
export function authorityErrorInfo(error: unknown): {
  code: AuthorityErrorCode | 'UNKNOWN';
  message: string;
} {
  if (isAuthorityError(error)) return { code: error.code, message: error.message };
  return {
    code: 'UNKNOWN',
    message: error instanceof Error ? error.message : 'Authority operation failed.',
  };
}
