import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTokenFromUrl,
  signSubscriptionToken,
  verifySubscriptionToken,
} from './subscriptionAuth';

const SECRET = 'test-secret-for-pactum-subscriptions-32-chars';
const ALICE = 'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR';
const NOW_MS = 1_800_000_000_000;

describe('subscription token verification (PACT-085)', () => {
  const validClaims = { sub: ALICE, pacts: ['1', '2'], exp: NOW_MS / 1000 + 300 };

  it('accepts a correctly signed token and de-duplicates pact scope', () => {
    const token = signSubscriptionToken(
      { ...validClaims, pacts: ['1', '2', '1'] },
      SECRET,
    );
    const result = verifySubscriptionToken(token, SECRET, NOW_MS);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.claims.sub, ALICE);
      assert.deepEqual(result.claims.pacts, ['1', '2']);
    }
  });

  it('fails closed when the secret is missing or too short', () => {
    const token = signSubscriptionToken(validClaims, SECRET);
    assert.deepEqual(verifySubscriptionToken(token, '', NOW_MS), {
      ok: false,
      code: 'AUTH_NOT_CONFIGURED',
    });
    assert.deepEqual(verifySubscriptionToken(token, 'short', NOW_MS), {
      ok: false,
      code: 'AUTH_NOT_CONFIGURED',
    });
  });

  it('rejects missing, malformed and tampered tokens', () => {
    const token = signSubscriptionToken(validClaims, SECRET);
    assert.deepEqual(verifySubscriptionToken(undefined, SECRET, NOW_MS), {
      ok: false,
      code: 'MISSING_TOKEN',
    });
    assert.deepEqual(verifySubscriptionToken('not-a-jwt', SECRET, NOW_MS), {
      ok: false,
      code: 'INVALID_TOKEN',
    });
    const parts = token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -1)}A`;
    assert.deepEqual(verifySubscriptionToken(tampered, SECRET, NOW_MS), {
      ok: false,
      code: 'INVALID_TOKEN',
    });
  });

  it('rejects expired tokens and invalid scopes/addresses', () => {
    assert.equal(
      verifySubscriptionToken(
        signSubscriptionToken({ ...validClaims, exp: NOW_MS / 1000 - 1 }, SECRET),
        SECRET,
        NOW_MS,
      ).ok,
      false,
    );
    const badAddress = verifySubscriptionToken(
      signSubscriptionToken({ ...validClaims, sub: 'not-an-address' }, SECRET),
      SECRET,
      NOW_MS,
    );
    assert.deepEqual(badAddress, { ok: false, code: 'INVALID_ADDRESS' });
    const badScope = verifySubscriptionToken(
      signSubscriptionToken({ ...validClaims, pacts: [] }, SECRET),
      SECRET,
      NOW_MS,
    );
    assert.deepEqual(badScope, { ok: false, code: 'INVALID_SCOPE' });
  });

  it('extracts the token from the upgrade URL only', () => {
    assert.equal(extractTokenFromUrl('/ws?token=abc'), 'abc');
    assert.equal(extractTokenFromUrl('/ws?other=abc'), null);
    assert.equal(extractTokenFromUrl(undefined), null);
  });
});
