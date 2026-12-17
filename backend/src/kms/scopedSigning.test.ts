import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ScopedSigningError, ScopedSigningService, SigningAuditEntry } from './scopedSigning';

async function setup() {
  const audit: SigningAuditEntry[] = [];
  let now = new Date('2026-12-17T00:00:00.000Z');
  const service = await ScopedSigningService.create({
    rotationOverlapMs: 60_000,
    tokenTtlSeconds: 300,
    now: () => now,
    audit: (entry) => audit.push(entry),
  });
  return {
    service,
    audit,
    advanceMs: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

async function assertSigningError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ScopedSigningError);
    assert.equal(error.code, code);
    return true;
  });
}

test('sponsor signs fee sponsorship and the authorization verifies', async () => {
  const { service, audit } = await setup();

  const token = await service.sign({
    role: 'sponsor',
    operation: 'fee_sponsorship',
    claims: { pactId: 'pact-1', maxStroops: 1000 },
  });
  const verified = await service.verify(token, {
    role: 'sponsor',
    operation: 'fee_sponsorship',
  });

  assert.equal(verified.role, 'sponsor');
  assert.equal(verified.keyVersion, 1);
  assert.equal(verified.claims.pactId, 'pact-1');
  assert.deepEqual(
    audit.map((entry) => entry.action),
    ['signed', 'verified'],
  );
});

test('roles cannot sign outside their scope', async () => {
  const { service, audit } = await setup();

  await assertSigningError(
    service.sign({ role: 'sponsor', operation: 'dispute_resolution', claims: { pactId: 'p' } }),
    'SIGNING_FORBIDDEN',
  );
  await assertSigningError(
    service.sign({ role: 'resolver', operation: 'fee_sponsorship', claims: { pactId: 'p' } }),
    'SIGNING_FORBIDDEN',
  );
  assert.deepEqual(
    audit.map((entry) => entry.action),
    ['sign_denied', 'sign_denied'],
  );
});

test('a sponsor token never verifies as a resolver authorization', async () => {
  const { service } = await setup();
  const token = await service.sign({
    role: 'sponsor',
    operation: 'fee_sponsorship',
    claims: { pactId: 'pact-1' },
  });

  await assertSigningError(
    service.verify(token, { role: 'resolver', operation: 'dispute_resolution' }),
    'SIGNING_VERIFICATION_FAILED',
  );
  await assertSigningError(
    service.verify(token, { role: 'sponsor', operation: 'dispute_resolution' }),
    'SIGNING_VERIFICATION_FAILED',
  );
});

test('expired authorizations fail verification', async () => {
  const { service, advanceMs } = await setup();
  const token = await service.sign({
    role: 'resolver',
    operation: 'dispute_resolution',
    claims: { pactId: 'pact-1', outcome: 'released' },
  });

  advanceMs(301_000);
  await assertSigningError(
    service.verify(token, { role: 'resolver', operation: 'dispute_resolution' }),
    'SIGNING_VERIFICATION_FAILED',
  );
});

test('rotation: old key verifies during overlap, fails after retirement', async () => {
  const { service, advanceMs } = await setup();
  const beforeRotation = await service.sign({
    role: 'sponsor',
    operation: 'fee_sponsorship',
    claims: { pactId: 'pact-1' },
  });

  const newVersion = await service.rotate('sponsor');
  assert.equal(newVersion, 2);
  assert.deepEqual(service.keyStatus('sponsor'), [
    { version: 1, status: 'retiring', retireAt: '2026-12-17T00:01:00.000Z' },
    { version: 2, status: 'active', retireAt: null },
  ]);

  // During the overlap the pre-rotation token still verifies, and new
  // signatures come from v2.
  const verifiedOld = await service.verify(beforeRotation, {
    role: 'sponsor',
    operation: 'fee_sponsorship',
  });
  assert.equal(verifiedOld.keyVersion, 1);
  const afterRotation = await service.sign({
    role: 'sponsor',
    operation: 'fee_sponsorship',
    claims: { pactId: 'pact-2' },
  });
  const verifiedNew = await service.verify(afterRotation, {
    role: 'sponsor',
    operation: 'fee_sponsorship',
  });
  assert.equal(verifiedNew.keyVersion, 2);

  // Past the overlap (but inside token TTL), v1 is retired and fails closed.
  advanceMs(61_000);
  assert.equal(service.keyStatus('sponsor')[0].status, 'retired');
  await assertSigningError(
    service.verify(beforeRotation, { role: 'sponsor', operation: 'fee_sponsorship' }),
    'SIGNING_VERIFICATION_FAILED',
  );
  const stillValid = await service.verify(afterRotation, {
    role: 'sponsor',
    operation: 'fee_sponsorship',
  });
  assert.equal(stillValid.keyVersion, 2);
});

test('rotating one role does not disturb the other', async () => {
  const { service } = await setup();
  const resolverToken = await service.sign({
    role: 'resolver',
    operation: 'dispute_resolution',
    claims: { pactId: 'pact-1' },
  });

  await service.rotate('sponsor');

  const verified = await service.verify(resolverToken, {
    role: 'resolver',
    operation: 'dispute_resolution',
  });
  assert.equal(verified.keyVersion, 1);
  assert.deepEqual(service.keyStatus('resolver'), [
    { version: 1, status: 'active', retireAt: null },
  ]);
});

test('public JWKS contains no private key material', async () => {
  const { service } = await setup();
  await service.rotate('resolver');

  const jwks = await service.publicJwks('resolver');
  assert.equal(jwks.keys.length, 2);
  for (const key of jwks.keys) {
    assert.equal(key.kty, 'EC');
    assert.equal('d' in key, false);
    assert.match(String(key.kid), /^pactum-resolver-v[12]$/);
  }
});

test('audit entries carry no claims or key material', async () => {
  const { service, audit } = await setup();
  await service.sign({
    role: 'sponsor',
    operation: 'fee_sponsorship',
    claims: { pactId: 'pact-secret', maxStroops: 424242 },
  });

  const serialized = JSON.stringify(audit);
  assert.equal(serialized.includes('pact-secret'), false);
  assert.equal(serialized.includes('424242'), false);
});
