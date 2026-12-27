import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  PAYMENT_RECEIPT_MEDIA_TYPE,
  PAYMENT_RECEIPT_V1,
  PAYMENT_RECEIPT_VERSION_HEADER,
  PAYMENT_RECEIPT_WITHHELD_FIELDS,
  PaymentReceiptError,
  buildPaymentReceiptV1,
  canonicalJson,
  resolvePaymentReceiptOutcome,
  resolvePaymentReceiptVersion,
  type SettlementSnapshot,
} from './paymentReceipts';
import type { PactRecord } from './types';

const SELLER = 'G' + 'A'.repeat(55);
const BUYER = 'G' + 'B'.repeat(55);
const RESOLVER = 'G' + 'D'.repeat(55);
const HASH = 'a'.repeat(64);
const CONTRACT = 'C' + 'A'.repeat(55);
const FUND_TX = 'b'.repeat(64);
const RELEASE_TX = 'c'.repeat(64);
const REFUND_TX = 'e'.repeat(64);

function pact(overrides: Partial<PactRecord> = {}): PactRecord {
  return {
    id: 'pact-433',
    seller: SELLER,
    buyer: BUYER,
    resolver: RESOLVER,
    status: 'accepted',
    currentVersion: 2,
    acceptedVersion: 2,
    termsHash: HASH,
    termsHashVersion: 'pact-terms.v1',
    terms: {
      title: 'Synthetic delivery',
      description: 'Private scope that must never leak into a receipt',
      amountMinor: 250_00,
      currency: 'USDC',
      dueAt: '2026-01-10T00:00:00.000Z',
      metadata: { internalRef: 'quote-8871' },
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-09T00:00:00.000Z',
    acceptedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  };
}

function settlement(overrides: Partial<SettlementSnapshot> = {}): SettlementSnapshot {
  return {
    network: 'testnet',
    contractId: CONTRACT,
    fundedMinor: 250_00,
    releasedMinor: 250_00,
    refundedMinor: 0,
    protocolFeeMinor: 250,
    resolverFeeMinor: 0,
    transactions: [
      { kind: 'fund', txHash: FUND_TX, ledgerSequence: 100, occurredAt: '2026-01-03T00:00:00.000Z' },
      { kind: 'release', txHash: RELEASE_TX, ledgerSequence: 140, occurredAt: '2026-01-08T00:00:00.000Z' },
    ],
    ...overrides,
  };
}

function expectReceiptError(fn: () => unknown, code: string, statusCode = 400): void {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof PaymentReceiptError, `expected PaymentReceiptError, got ${String(error)}`);
    assert.equal(error.code, code);
    assert.equal(error.statusCode, statusCode);
    return;
  }
  assert.fail(`expected ${code}`);
}

test('a paid receipt is versioned, deterministic and self-verifying', () => {
  const now = new Date('2026-01-09T12:00:00.000Z');
  const first = buildPaymentReceiptV1({ pact: pact(), settlement: settlement(), now });
  const second = buildPaymentReceiptV1({ pact: pact(), settlement: settlement(), now });

  assert.equal(first.schemaVersion, PAYMENT_RECEIPT_V1);
  assert.equal(first.outcome, 'paid');
  assert.deepEqual(first, second, 'same inputs must produce byte-identical receipts');
  assert.match(first.receiptId, /^[a-f0-9]{64}$/);

  // receiptId is the digest of the receipt body, so a client can verify it.
  const { receiptId, ...body } = first;
  assert.equal(receiptId, createHash('sha256').update(canonicalJson(body)).digest('hex'));

  assert.equal(first.amounts.netToSellerMinor, 250_00 - 250);
  assert.equal(first.amounts.agreedMinor, 250_00);
  assert.equal(first.settlement.confirmedAt, '2026-01-08T00:00:00.000Z');
  assert.equal(first.pact.versionDigestAlgorithm, 'pact-terms.v1');
  assert.deepEqual(first.disclosure.withheldFields, [...PAYMENT_RECEIPT_WITHHELD_FIELDS]);

  // Private fields must not appear anywhere in the serialised receipt.
  const serialised = JSON.stringify(first);
  assert.equal(serialised.includes('Private scope'), false);
  assert.equal(serialised.includes('quote-8871'), false);
  assert.equal(serialised.includes('internalRef'), false);
});

test('legacy pacts render with the documented legacy digest algorithm', () => {
  const receipt = buildPaymentReceiptV1({
    pact: pact({ termsHashVersion: undefined }),
    settlement: settlement(),
    now: new Date('2026-01-09T12:00:00.000Z'),
  });
  assert.equal(receipt.pact.versionDigestAlgorithm, 'pact-terms.v1.legacy');
  assert.equal(receipt.pact.version, 2);
});

test('outcome covers paid, refunded, split, cancelled and not-yet-final', () => {
  assert.equal(
    resolvePaymentReceiptOutcome({ pactStatus: 'accepted', agreedMinor: 100, fundedMinor: 100, releasedMinor: 100, refundedMinor: 0 }),
    'paid',
  );
  assert.equal(
    resolvePaymentReceiptOutcome({ pactStatus: 'cancelled', agreedMinor: 100, fundedMinor: 100, releasedMinor: 0, refundedMinor: 100 }),
    'cancelled',
  );
  assert.equal(
    resolvePaymentReceiptOutcome({ pactStatus: 'accepted', agreedMinor: 100, fundedMinor: 100, releasedMinor: 0, refundedMinor: 100 }),
    'refunded',
  );
  assert.equal(
    resolvePaymentReceiptOutcome({ pactStatus: 'frozen', agreedMinor: 100, fundedMinor: 100, releasedMinor: 60, refundedMinor: 40 }),
    'partially_resolved',
  );
  // A release that landed before the cancel is still money moved.
  assert.equal(
    resolvePaymentReceiptOutcome({ pactStatus: 'cancelled', agreedMinor: 100, fundedMinor: 100, releasedMinor: 100, refundedMinor: 0 }),
    'paid',
  );
  // Escrow funded but release still in flight: nothing final to report.
  assert.equal(
    resolvePaymentReceiptOutcome({ pactStatus: 'accepted', agreedMinor: 100, fundedMinor: 100, releasedMinor: 0, refundedMinor: 0 }),
    null,
  );
  assert.equal(
    resolvePaymentReceiptOutcome({ pactStatus: 'accepted', agreedMinor: 100, fundedMinor: 0, releasedMinor: 0, refundedMinor: 0 }),
    null,
  );
});

test('a split resolution receipt totals the agreed amount', () => {
  const receipt = buildPaymentReceiptV1({
    pact: pact({ status: 'frozen' }),
    settlement: settlement({
      releasedMinor: 150_00,
      refundedMinor: 100_00,
      protocolFeeMinor: 100,
      transactions: [
        { kind: 'fund', txHash: FUND_TX, ledgerSequence: 100, occurredAt: '2026-01-03T00:00:00.000Z' },
        { kind: 'release', txHash: RELEASE_TX, ledgerSequence: 140, occurredAt: '2026-01-08T00:00:00.000Z' },
        { kind: 'refund', txHash: REFUND_TX, ledgerSequence: 141, occurredAt: '2026-01-08T01:00:00.000Z' },
      ],
    }),
    now: new Date('2026-01-09T12:00:00.000Z'),
  });
  assert.equal(receipt.outcome, 'partially_resolved');
  assert.equal(receipt.amounts.releasedMinor + receipt.amounts.refundedMinor, receipt.amounts.agreedMinor);
  assert.equal(receipt.settlement.confirmedAt, '2026-01-08T01:00:00.000Z');
});

test('fail-closed: malformed settlement inputs are refused, never coerced', () => {
  const base = { pact: pact(), now: new Date('2026-01-09T12:00:00.000Z') };
  const build = (overrides: Partial<SettlementSnapshot>) =>
    buildPaymentReceiptV1({ ...base, settlement: settlement(overrides) });

  expectReceiptError(() => build({ fundedMinor: 1.5 }), 'RECEIPT_SOURCE_INVALID');
  expectReceiptError(() => build({ releasedMinor: -1 }), 'RECEIPT_SOURCE_INVALID');
  expectReceiptError(() => build({ fundedMinor: 300_00 }), 'RECEIPT_SOURCE_INVALID');
  expectReceiptError(
    () => build({ releasedMinor: 200_00, refundedMinor: 100_00 }),
    'RECEIPT_SOURCE_INVALID',
  );
  expectReceiptError(() => build({ protocolFeeMinor: 250_01 }), 'RECEIPT_SOURCE_INVALID');
  expectReceiptError(
    () => build({ contractId: 'not-a-contract' }),
    'RECEIPT_SOURCE_INVALID',
  );
  expectReceiptError(
    () => build({ transactions: [{ kind: 'fund', txHash: 'abc', ledgerSequence: 1, occurredAt: '2026-01-03T00:00:00.000Z' }] }),
    'RECEIPT_SOURCE_INVALID',
  );
  expectReceiptError(
    () =>
      build({
        transactions: [
          { kind: 'fund', txHash: FUND_TX, ledgerSequence: 100, occurredAt: '2026-01-03T00:00:00.000Z' },
          { kind: 'release', txHash: FUND_TX, ledgerSequence: 140, occurredAt: '2026-01-08T00:00:00.000Z' },
        ],
      }),
    'RECEIPT_SOURCE_INVALID',
  );
  expectReceiptError(
    () => buildPaymentReceiptV1({ ...base, version: 'v2', settlement: settlement() }),
    'UNSUPPORTED_RECEIPT_VERSION',
  );
  // Not final yet -> 409, so a client knows to retry rather than cache an empty receipt.
  expectReceiptError(
    () => build({ releasedMinor: 0, protocolFeeMinor: 0, transactions: [
      { kind: 'fund', txHash: FUND_TX, ledgerSequence: 100, occurredAt: '2026-01-03T00:00:00.000Z' },
    ] }),
    'RECEIPT_NOT_FINAL',
    409,
  );
});

test('transaction hashes must back the reported totals in both directions', () => {
  const base = { pact: pact(), now: new Date('2026-01-09T12:00:00.000Z') };
  // Released money with no release hash.
  expectReceiptError(
    () =>
      buildPaymentReceiptV1({
        ...base,
        settlement: settlement({
          transactions: [
            { kind: 'fund', txHash: FUND_TX, ledgerSequence: 100, occurredAt: '2026-01-03T00:00:00.000Z' },
          ],
        }),
      }),
    'RECEIPT_SOURCE_INVALID',
  );
  // A release hash for money that never moved.
  expectReceiptError(
    () =>
      buildPaymentReceiptV1({
        ...base,
        settlement: settlement({ releasedMinor: 0, protocolFeeMinor: 0 }),
      }),
    'RECEIPT_SOURCE_INVALID',
  );
  // A refund hash with no refunded amount.
  expectReceiptError(
    () =>
      buildPaymentReceiptV1({
        ...base,
        settlement: settlement({
          refundedMinor: 0,
          transactions: [
            { kind: 'fund', txHash: FUND_TX, ledgerSequence: 100, occurredAt: '2026-01-03T00:00:00.000Z' },
            { kind: 'release', txHash: RELEASE_TX, ledgerSequence: 140, occurredAt: '2026-01-08T00:00:00.000Z' },
            { kind: 'refund', txHash: REFUND_TX, ledgerSequence: 141, occurredAt: '2026-01-08T01:00:00.000Z' },
          ],
        }),
      }),
    'RECEIPT_SOURCE_INVALID',
  );
});

test('version negotiation honours the query string and the Accept media type', () => {
  assert.equal(resolvePaymentReceiptVersion(undefined, undefined), PAYMENT_RECEIPT_V1);
  assert.equal(resolvePaymentReceiptVersion('v1', undefined), PAYMENT_RECEIPT_V1);
  assert.equal(resolvePaymentReceiptVersion(PAYMENT_RECEIPT_V1, undefined), PAYMENT_RECEIPT_V1);
  assert.equal(
    resolvePaymentReceiptVersion(undefined, `text/html, ${PAYMENT_RECEIPT_MEDIA_TYPE};q=0.9`),
    PAYMENT_RECEIPT_V1,
  );
  expectReceiptError(() => resolvePaymentReceiptVersion('v9', undefined), 'UNSUPPORTED_RECEIPT_VERSION');
  expectReceiptError(
    () => resolvePaymentReceiptVersion(undefined, 'application/vnd.pactum.payment-receipt.v7+json'),
    'UNSUPPORTED_RECEIPT_VERSION',
  );
});

test('the receipts router serves participants only and advertises its version', async () => {
  const express = (await import('express')).default;
  const { createPaymentReceiptsRouter } = await import('./paymentReceipts');

  const subject = (primaryAddress: string) => ({
    primaryAddress,
    linkedAddresses: [] as string[],
    sessionId: 'session-test',
    issuedAt: 0,
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  const auth = {
    authenticateToken: async (token: string) => {
      if (token === 'seller') return subject(SELLER);
      if (token === 'buyer') return subject(BUYER);
      if (token === 'stranger') return subject('G' + 'F'.repeat(55));
      throw new Error('invalid token');
    },
  };
  const store = { getPact: async (id: string) => (id === 'pact-433' ? pact() : null) };
  const settlements = {
    loadSettlement: async (id: string) => (id === 'pact-433' ? settlement() : null),
  };

  const app = express();
  app.use(express.json());
  app.use('/pacts', createPaymentReceiptsRouter(auth as never, store as never, settlements as never, {
    now: () => new Date('2026-01-09T12:00:00.000Z'),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no test address');
    const base = `http://127.0.0.1:${address.port}/pacts/pact-433/receipt`;

    assert.equal((await fetch(base)).status, 401);

    const stranger = await fetch(base, { headers: { authorization: 'Bearer stranger' } });
    // 404, not 403: the endpoint must not confirm a pact exists.
    assert.equal(stranger.status, 404);

    const ok = await fetch(base, { headers: { authorization: 'Bearer buyer' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get(PAYMENT_RECEIPT_VERSION_HEADER), PAYMENT_RECEIPT_V1);
    assert.equal(ok.headers.get('content-type')?.startsWith(PAYMENT_RECEIPT_MEDIA_TYPE), true);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const receipt = (await ok.json()) as { schemaVersion: string; receiptId: string; outcome: string };
    assert.equal(receipt.schemaVersion, PAYMENT_RECEIPT_V1);
    assert.equal(receipt.outcome, 'paid');
    assert.equal(ok.headers.get('etag'), `"${receipt.receiptId}"`);

    const pinned = await fetch(`${base}?version=v1`, { headers: { authorization: 'Bearer seller' } });
    assert.equal(pinned.status, 200);

    const unsupported = await fetch(`${base}?version=v9`, { headers: { authorization: 'Bearer seller' } });
    assert.equal(unsupported.status, 400);
    assert.equal((await unsupported.json() as { error: string }).error, 'UNSUPPORTED_RECEIPT_VERSION');

    const versions = await fetch(`${base}/versions`);
    assert.equal(versions.status, 200);
    const advertised = (await versions.json()) as { default: string; supported: string[] };
    assert.equal(advertised.default, PAYMENT_RECEIPT_V1);
    assert.deepEqual(advertised.supported, [PAYMENT_RECEIPT_V1]);

    const missing = await fetch(`http://127.0.0.1:${address.port}/pacts/unknown/receipt`, {
      headers: { authorization: 'Bearer seller' },
    });
    assert.equal(missing.status, 404);

  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('a pact with no settlement record reports 409 instead of an empty receipt', async () => {
  const express = (await import('express')).default;
  const { createPaymentReceiptsRouter } = await import('./paymentReceipts');
  const auth = {
    authenticateToken: async () => ({
      primaryAddress: SELLER,
      linkedAddresses: [] as string[],
      sessionId: 'session-test',
      issuedAt: 0,
      expiresAt: Number.MAX_SAFE_INTEGER,
    }),
  };
  const app = express();
  app.use(
    '/pacts',
    createPaymentReceiptsRouter(
      auth as never,
      { getPact: async () => pact() } as never,
      { loadSettlement: async () => null } as never,
    ),
  );
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no test address');
    const response = await fetch(`http://127.0.0.1:${address.port}/pacts/pact-433/receipt`, {
      headers: { authorization: 'Bearer seller' },
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json() as { error: string }).error, 'RECEIPT_NOT_AVAILABLE');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
