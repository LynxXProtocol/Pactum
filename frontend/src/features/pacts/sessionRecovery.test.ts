import { describe, expect, it, vi } from 'vitest';
import {
  authorizeProtectedAction,
  clearPrivateDataOnLogout,
  decodeSessionToken,
  deleteSafeDraft,
  evaluateSession,
  listSafeDrafts,
  loadSafeDraft,
  runProtectedAction,
  saveSafeDraft,
  SessionRecoveryError,
  type SafePactDraftInput,
} from './sessionRecovery';
import {
  createFixtureReauthenticate,
  createFixtureRoleChecker,
  createFixtureSafeDraft,
  createFixtureSessionToken,
  FIXTURE_SESSION_ADDRESS,
  FIXTURE_SESSION_LINKED_ADDRESS,
  FIXTURE_SESSION_NOW_SECONDS,
  FIXTURE_SESSION_OTHER_ADDRESS,
  FIXTURE_SESSION_PACT_ID,
} from './sessionRecoveryFixtures';

class FakeStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  keys(): string[] {
    return [...this.values.keys()];
  }
}

describe('PACT-106 session expiry and account-change detection', () => {
  it('decodes public claims and accepts primary and linked accounts', () => {
    const token = createFixtureSessionToken({
      linkedAddresses: [FIXTURE_SESSION_LINKED_ADDRESS],
    });
    expect(decodeSessionToken(token)).toMatchObject({
      primaryAddress: FIXTURE_SESSION_ADDRESS,
      linkedAddresses: [FIXTURE_SESSION_LINKED_ADDRESS],
      expiresAt: FIXTURE_SESSION_NOW_SECONDS + 3600,
    });

    const active = evaluateSession({
      address: FIXTURE_SESSION_ADDRESS,
      token,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
    });
    expect(active.state).toBe('active');
    if (active.state === 'active') {
      expect(active.primaryAddress).toBe(FIXTURE_SESSION_ADDRESS);
      expect(active.expiresAt).toBe(FIXTURE_SESSION_NOW_SECONDS + 3600);
    }

    const linked = evaluateSession({
      address: FIXTURE_SESSION_LINKED_ADDRESS,
      token,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
    });
    expect(linked.state).toBe('active');
  });

  it('reports disconnected, missing, invalid, expired and changed-account sessions explicitly', () => {
    const token = createFixtureSessionToken();

    expect(evaluateSession({ address: null, token }).state).toBe('wallet_disconnected');
    expect(
      evaluateSession({ address: FIXTURE_SESSION_ADDRESS, token: null }).state,
    ).toBe('session_missing');
    expect(
      evaluateSession({ address: FIXTURE_SESSION_ADDRESS, token: 'not.a.valid-token' }).state,
    ).toBe('session_invalid');

    expect(decodeSessionToken('tampered.payload.signature')).toBeNull();
    const malformed = `${'e30'}.${btoa(JSON.stringify({ primaryAddress: 'bad' }))}.sig`;
    expect(decodeSessionToken(malformed)).toBeNull();

    const expired = evaluateSession({
      address: FIXTURE_SESSION_ADDRESS,
      token: token,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS + 3600,
    });
    expect(expired.state).toBe('session_expired');
    if (expired.state === 'session_expired') {
      expect(expired.message).toContain('expired');
      expect(expired.expiresAt).toBe(FIXTURE_SESSION_NOW_SECONDS + 3600);
    }

    const changed = evaluateSession({
      address: FIXTURE_SESSION_OTHER_ADDRESS,
      token,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
    });
    expect(changed.state).toBe('account_changed');
    if (changed.state === 'account_changed') {
      expect(changed.message).toContain('previous account');
    }
  });
});

describe('PACT-106 safe local drafts and private-data logout cleanup', () => {
  it('saves and lists only safe public fields for the owning account', () => {
    const storage = new FakeStorage();
    const saved = saveSafeDraft(
      storage,
      createFixtureSafeDraft({ ownerAddress: FIXTURE_SESSION_ADDRESS.toLowerCase() }),
      Date.parse('2026-12-16T12:00:00Z'),
    );
    expect(saved.ownerAddress).toBe(FIXTURE_SESSION_ADDRESS);
    expect(saved.updatedAt).toBe('2026-12-16T12:00:00.000Z');
    expect(saved.asset).toBe('XLM');
    expect(loadSafeDraft(storage, FIXTURE_SESSION_ADDRESS, FIXTURE_SESSION_PACT_ID)).toEqual(saved);
    expect(listSafeDrafts(storage, FIXTURE_SESSION_ADDRESS)).toEqual([saved]);
    expect(listSafeDrafts(storage, FIXTURE_SESSION_OTHER_ADDRESS)).toEqual([]);
    expect(
      loadSafeDraft(storage, FIXTURE_SESSION_OTHER_ADDRESS, FIXTURE_SESSION_PACT_ID),
    ).toBeNull();

    const raw = storage.getItem(storage.keys()[0]!) ?? '';
    expect(raw).toContain(FIXTURE_SESSION_PACT_ID);
    expect(raw).not.toMatch(/terms|evidence|signature|token|seed|secret/i);
  });

  it('rejects private fields and malformed values before writing to storage', () => {
    const storage = new FakeStorage();
    const attempts: Array<Record<string, unknown>> = [
      { ...createFixtureSafeDraft(), terms: 'private agreement text' },
      { ...createFixtureSafeDraft(), evidence: 'private-evidence-id' },
      { ...createFixtureSafeDraft(), signature: 'base64-signature' },
      { ...createFixtureSafeDraft(), authToken: 'token-value' },
    ];
    for (const payload of attempts) {
      expect(() => saveSafeDraft(storage, payload as unknown as SafePactDraftInput)).toThrow(
        SessionRecoveryError,
      );
    }
    expect(storage.length).toBe(0);

    const invalid: Array<Partial<SafePactDraftInput>> = [
      { ownerAddress: 'not-an-address' },
      { pactId: 'bad pact id' },
      { counterparty: 'bad' },
      { amount: '12.12345678' },
      { asset: 'usd coin' },
      { dueAt: 'not a date' },
    ];
    for (const override of invalid) {
      expect(() => saveSafeDraft(storage, createFixtureSafeDraft(override))).toThrow(
        SessionRecoveryError,
      );
    }
    expect(storage.length).toBe(0);
  });

  it('ignores malformed or tampered draft records and deletes only the requested draft', () => {
    const storage = new FakeStorage();
    const saved = saveSafeDraft(storage, createFixtureSafeDraft());
    const key = storage.keys()[0]!;
    storage.setItem(`${key}:broken`, '{"not":"a draft"}');
    storage.setItem(
      `pactum.pact-draft.v1:${FIXTURE_SESSION_ADDRESS}:pact-leak`,
      JSON.stringify({ ...saved, pactId: 'pact-leak', terms: 'private term' }),
    );
    expect(listSafeDrafts(storage, FIXTURE_SESSION_ADDRESS)).toEqual([saved]);

    deleteSafeDraft(storage, FIXTURE_SESSION_ADDRESS, FIXTURE_SESSION_PACT_ID);
    expect(listSafeDrafts(storage, FIXTURE_SESSION_ADDRESS)).toEqual([]);
  });

  it('clears private session keys on logout but keeps owner-bound safe drafts', () => {
    const local = new FakeStorage();
    const session = new FakeStorage();
    const draft = saveSafeDraft(local, createFixtureSafeDraft());
    local.setItem('pactum.private.terms-copy', 'private agreement text');
    local.setItem('pactum.private.evidence-cache', 'ciphertext');
    local.setItem('pactum_auth_session', '{"token":"secret"}');
    local.setItem('pactum_wallet_state', '{"provider":"freighter"}');
    session.setItem('pactum_auth_session', '{"token":"secret"}');
    session.setItem('pactum.private.signing-draft', 'xdr');

    const result = clearPrivateDataOnLogout(local, session);
    expect(result.removedKeys).toContain('pactum.private.terms-copy');
    expect(result.removedKeys).toContain('pactum.private.evidence-cache');
    expect(result.removedKeys).toContain('pactum_auth_session');
    expect(local.getItem('pactum.private.terms-copy')).toBeNull();
    expect(local.getItem('pactum_auth_session')).toBeNull();
    expect(session.getItem('pactum.private.signing-draft')).toBeNull();
    expect(session.getItem('pactum_auth_session')).toBeNull();
    expect(local.getItem('pactum_wallet_state')).not.toBeNull();
    expect(listSafeDrafts(local, FIXTURE_SESSION_ADDRESS)).toEqual([draft]);
  });
});

describe('PACT-106 protected-action reauthentication and role recheck', () => {
  const baseToken = createFixtureSessionToken();
  const activeGate = {
    action: 'release_payment',
    account: FIXTURE_SESSION_ADDRESS,
    token: baseToken,
    pactId: FIXTURE_SESSION_PACT_ID,
    requiredRole: 'buyer' as const,
  };

  it('allows an active session only after the role check succeeds', async () => {
    const checker = vi.fn(createFixtureRoleChecker('buyer'));
    const decision = await authorizeProtectedAction({
      ...activeGate,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      checkRoleEligibility: checker,
    });
    expect(decision).toMatchObject({
      allowed: true,
      role: 'buyer',
      reauthenticated: false,
    });
    expect(checker).toHaveBeenCalledWith({
      account: FIXTURE_SESSION_ADDRESS,
      token: baseToken,
      pactId: FIXTURE_SESSION_PACT_ID,
    });
  });

  it('requires explicit reauthentication before checking role and retries with the fresh token', async () => {
    const expiredToken = createFixtureSessionToken({
      expiresAt: FIXTURE_SESSION_NOW_SECONDS - 10,
    });
    const freshToken = createFixtureSessionToken({
      expiresAt: FIXTURE_SESSION_NOW_SECONDS + 7200,
    });
    const order: string[] = [];
    const checker = vi.fn(async () => {
      order.push('role');
      return { allowed: true, role: 'buyer' as const };
    });

    const denied = await authorizeProtectedAction({
      ...activeGate,
      token: expiredToken,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      checkRoleEligibility: checker,
    });
    expect(denied).toMatchObject({ allowed: false, reason: 'session_expired' });
    expect(checker).not.toHaveBeenCalled();

    const allowed = await authorizeProtectedAction({
      ...activeGate,
      token: expiredToken,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      allowReauthenticate: true,
      reauthenticate: async () => {
        order.push('reauth');
        return { token: freshToken };
      },
      checkRoleEligibility: checker,
    });
    expect(order).toEqual(['reauth', 'role']);
    expect(allowed).toMatchObject({
      allowed: true,
      role: 'buyer',
      reauthenticated: true,
      token: freshToken,
    });
  });

  it('reauthenticates after an account change and checks the new account role', async () => {
    const checker = vi.fn(createFixtureRoleChecker('seller'));
    const decision = await authorizeProtectedAction({
      ...activeGate,
      account: FIXTURE_SESSION_OTHER_ADDRESS,
      requiredRole: 'seller',
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      allowReauthenticate: true,
      reauthenticate: createFixtureReauthenticate(FIXTURE_SESSION_OTHER_ADDRESS),
      checkRoleEligibility: checker,
    });
    expect(decision).toMatchObject({ allowed: true, role: 'seller', reauthenticated: true });
    expect(checker).toHaveBeenCalledWith(
      expect.objectContaining({ account: FIXTURE_SESSION_OTHER_ADDRESS }),
    );
    expect(checker.mock.calls[0]?.[0].token).not.toBe(baseToken);
  });

  it('fails closed when reauthentication fails, role is denied, changed, or unavailable', async () => {
    const expired = {
      ...activeGate,
      token: createFixtureSessionToken({ expiresAt: FIXTURE_SESSION_NOW_SECONDS - 1 }),
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      allowReauthenticate: true,
    };

    const notCompleted = await authorizeProtectedAction({
      ...expired,
      reauthenticate: async () => null,
      checkRoleEligibility: createFixtureRoleChecker('buyer'),
    });
    expect(notCompleted).toMatchObject({ allowed: false, reason: 'reauth_failed' });

    const threw = await authorizeProtectedAction({
      ...expired,
      reauthenticate: async () => {
        throw new Error('Wallet rejected');
      },
      checkRoleEligibility: createFixtureRoleChecker('buyer'),
    });
    expect(threw).toMatchObject({ allowed: false, reason: 'reauth_failed' });

    const denied = await authorizeProtectedAction({
      ...activeGate,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      checkRoleEligibility: createFixtureRoleChecker(null),
    });
    expect(denied).toMatchObject({ allowed: false, reason: 'role_denied' });

    const changed = await authorizeProtectedAction({
      ...activeGate,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      checkRoleEligibility: createFixtureRoleChecker('seller'),
    });
    expect(changed).toMatchObject({ allowed: false, reason: 'role_changed' });

    const unavailable = await authorizeProtectedAction({
      ...activeGate,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      checkRoleEligibility: async () => {
        throw new Error('Network error');
      },
    });
    expect(unavailable).toMatchObject({ allowed: false, reason: 'role_check_failed' });

    const missing = await authorizeProtectedAction({
      ...activeGate,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
    });
    expect(missing).toMatchObject({ allowed: false, reason: 'role_check_failed' });

    const malformed = await authorizeProtectedAction({
      ...activeGate,
      nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
      checkRoleEligibility: async () =>
        ({ allowed: true, role: 'not-a-role' }) as unknown as { allowed: boolean; role: null },
    });
    expect(malformed).toMatchObject({ allowed: false, reason: 'role_check_failed' });
  });

  it('runs a protected action only after the gate allows it', async () => {
    const action = vi.fn(() => 'released');
    const blocked = await runProtectedAction(
      {
        ...activeGate,
        nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
        checkRoleEligibility: createFixtureRoleChecker('seller'),
      },
      action,
    );
    expect(blocked.decision.allowed).toBe(false);
    expect(blocked.result).toBeNull();
    expect(action).not.toHaveBeenCalled();

    const allowed = await runProtectedAction(
      {
        ...activeGate,
        nowSeconds: FIXTURE_SESSION_NOW_SECONDS,
        checkRoleEligibility: createFixtureRoleChecker('buyer'),
      },
      action,
    );
    expect(allowed.result).toBe('released');
    expect(action).toHaveBeenCalledTimes(1);
  });
});
