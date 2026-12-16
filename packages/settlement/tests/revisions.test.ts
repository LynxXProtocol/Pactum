/**
 * PACT-034 / issue #409 — "Submit delivery commitments with immutable versions".
 *
 * Covers the two in-scope behaviours (record revision + evidence digest under
 * seller authorization; reject delivery before funding or after settlement) plus
 * the approval binding that makes the revision immutable in practice: a buyer
 * approval covers one revision and one digest, and a newer revision invalidates
 * it as a settlement gate.
 */
import { describe, expect, it } from 'vitest';

import { DeliveryLedger, type DeliveryEvent } from '../src/delivery.js';
import { SettlementError, isSettlementError } from '../src/errors.js';
import { digestPayload, sha256Hex, toBytes } from '../src/canonical.js';
import { FixedClock, type FundingState, type PactLifecycle } from '../src/types.js';
import {
  DELIVERY_V1,
  DELIVERY_V1_DIGEST,
  DELIVERY_V2,
  DELIVERY_V2_DIGEST,
  EVIDENCE_V1,
  EVIDENCE_V1_DIGEST,
  FIXTURE_BUYER,
  FIXTURE_DIGESTS,
  FIXTURE_DUE_AT,
  FIXTURE_NOW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  FixturePactReader,
  FixturePolicyReader,
  makePact,
  makePolicy,
} from './fixtures.js';

function harness(options: { fundingState?: FundingState; lifecycle?: PactLifecycle } = {}) {
  const clock = new FixedClock(FIXTURE_NOW);
  const pact = makePact({
    ...(options.fundingState ? { fundingState: options.fundingState } : {}),
    ...(options.lifecycle ? { lifecycle: options.lifecycle } : {}),
  });
  const pacts = new FixturePactReader([pact]);
  const policies = new FixturePolicyReader([makePolicy()]);
  const events: DeliveryEvent[] = [];
  const ledger = new DeliveryLedger({
    pacts,
    policies,
    clock,
    onEvent: (event) => events.push(event),
  });
  return { clock, pact, pacts, policies, ledger, events };
}

function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (error) {
    expect(isSettlementError(error)).toBe(true);
    const settlementError = error as SettlementError;
    expect(settlementError.code).toBe(code);
    // Every rejection must serialise without leaking artifact bytes.
    const wire = JSON.stringify(settlementError.toJSON());
    expect(wire).not.toContain(DELIVERY_V1);
    expect(wire).not.toContain(EVIDENCE_V1);
    return settlementError;
  }
  throw new Error(`Expected settlement error ${code}, but the call succeeded.`);
}

describe('digest primitives', () => {
  it('matches pinned sha256 vectors for the fixture artifacts', () => {
    expect(FIXTURE_DIGESTS.deliveryV1).toBe(DELIVERY_V1_DIGEST);
    expect(FIXTURE_DIGESTS.deliveryV2).toBe(DELIVERY_V2_DIGEST);
    expect(FIXTURE_DIGESTS.evidenceV1).toBe(EVIDENCE_V1_DIGEST);
  });

  it('produces the same digest for a string payload and its UTF-8 bytes', () => {
    expect(digestPayload(DELIVERY_V1)).toBe(sha256Hex(toBytes(DELIVERY_V1)));
  });
});

describe('submitDelivery', () => {
  it('records revision 1 with content and evidence digests under seller authorization', () => {
    const { ledger, pact, events } = harness();

    const result = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'delivery-attempt-1',
      declaredContentDigest: DELIVERY_V1_DIGEST,
      declaredEvidenceDigest: EVIDENCE_V1_DIGEST,
    });

    expect(result.duplicate).toBe(false);
    expect(result.revision).toMatchObject({
      pactId: pact.pactId,
      revision: 1,
      seller: FIXTURE_SELLER,
      contentDigest: DELIVERY_V1_DIGEST,
      evidenceDigest: EVIDENCE_V1_DIGEST,
      submittedAt: FIXTURE_NOW,
      previousRevision: null,
      previousContentDigest: null,
    });
    expect(ledger.getRevisions(pact.pactId)).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual(['delivery.revision_recorded']);
  });

  it('keeps every prior revision addressable after a new revision is submitted', () => {
    const { ledger, pact } = harness();

    ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'revision-1',
    });

    const second = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 2,
      content: DELIVERY_V2,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'revision-2',
    });

    expect(second.revision).toMatchObject({
      revision: 2,
      contentDigest: DELIVERY_V2_DIGEST,
      previousRevision: 1,
      previousContentDigest: DELIVERY_V1_DIGEST,
    });

    const revisions = ledger.getRevisions(pact.pactId);
    expect(revisions.map((entry) => entry.revision)).toEqual([1, 2]);
    expect(revisions[0]!.contentDigest).toBe(DELIVERY_V1_DIGEST);
  });

  it('freezes recorded revisions so later work cannot rewrite history', () => {
    const { ledger, pact } = harness();
    const { revision } = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'freeze-check',
    });

    expect(Object.isFrozen(revision)).toBe(true);
    expect(Object.isFrozen(ledger.getRevisions(pact.pactId))).toBe(true);
    expect(() => {
      (revision as unknown as { contentDigest: string }).contentDigest = 'deadbeef';
    }).toThrow(TypeError);
    expect(ledger.getRevisions(pact.pactId)[0]!.contentDigest).toBe(DELIVERY_V1_DIGEST);
  });

  it('rejects a caller that is not the seller', () => {
    const { ledger, pact } = harness();
    const error = expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_BUYER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'buyer-attempt',
        }),
      'SELLER_ROLE_REQUIRED',
    );
    expect(error.status).toBe(403);
    expect(ledger.getRevisions(pact.pactId)).toHaveLength(0);
  });

  it('rejects a caller unrelated to the pact', () => {
    const { ledger, pact } = harness();
    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_OUTSIDER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'outsider',
        }),
      'SELLER_ROLE_REQUIRED',
    );
  });

  it.each<FundingState>(['draft', 'awaiting_funding', 'funding_pending'])(
    'rejects delivery before funding (state: %s)',
    (fundingState) => {
      const { ledger, pact } = harness({ fundingState });
      const error = expectCode(
        () =>
          ledger.submitDelivery({
            pactId: pact.pactId,
            actor: FIXTURE_SELLER,
            expectedRevision: 1,
            content: DELIVERY_V1,
            evidence: EVIDENCE_V1,
            idempotencyKey: `pre-funding-${fundingState}`,
          }),
        'PACT_NOT_FUNDED',
      );
      expect(error.details.fundingState).toBe(fundingState);
      expect(error.status).toBe(409);
      expect(ledger.getRevisions(pact.pactId)).toHaveLength(0);
    },
  );

  it.each<FundingState>(['released', 'refunded', 'cancelled'])(
    'rejects delivery after settlement (state: %s)',
    (fundingState) => {
      const { ledger, pact } = harness({ fundingState });
      const error = expectCode(
        () =>
          ledger.submitDelivery({
            pactId: pact.pactId,
            actor: FIXTURE_SELLER,
            expectedRevision: 1,
            content: DELIVERY_V1,
            evidence: EVIDENCE_V1,
            idempotencyKey: `post-settlement-${fundingState}`,
          }),
        'PACT_ALREADY_SETTLED',
      );
      expect(error.details.fundingState).toBe(fundingState);
    },
  );

  it('rejects delivery while a dispute freeze is active', () => {
    const { ledger, pact } = harness({ lifecycle: 'frozen' });
    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'frozen',
        }),
      'PACT_FROZEN',
    );
  });

  it('rejects an unknown pact', () => {
    const { ledger } = harness();
    const error = expectCode(
      () =>
        ledger.submitDelivery({
          pactId: 'pact-does-not-exist',
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'unknown',
        }),
      'PACT_NOT_FOUND',
    );
    expect(error.status).toBe(404);
  });

  it('rejects empty content and empty evidence separately', () => {
    const { ledger, pact } = harness();
    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: '',
          evidence: EVIDENCE_V1,
          idempotencyKey: 'empty-content',
        }),
      'DELIVERY_EMPTY',
    );
    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: new Uint8Array([]),
          idempotencyKey: 'empty-evidence',
        }),
      'DELIVERY_EMPTY',
    );
  });

  it('rejects a declared digest that does not match the received bytes', () => {
    const { ledger, pact } = harness();
    const error = expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V2,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'tampered-digest',
          declaredContentDigest: DELIVERY_V1_DIGEST,
        }),
      'DIGEST_MISMATCH',
    );
    expect(error.details.expectedDigest).toBe(DELIVERY_V2_DIGEST);
  });

  it('requires an idempotency key', () => {
    const { ledger, pact } = harness();
    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: EVIDENCE_V1,
          idempotencyKey: '   ',
        }),
      'INVALID_REQUEST',
    );
  });

  it('replays a duplicate submission instead of appending a second revision', () => {
    const { ledger, pact, events } = harness();
    const first = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'retry-key',
    });
    const replay = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'retry-key',
    });

    expect(replay.duplicate).toBe(true);
    expect(replay.revision).toEqual(first.revision);
    expect(ledger.getRevisions(pact.pactId)).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual([
      'delivery.revision_recorded',
      'delivery.revision_duplicate',
    ]);
  });

  it('replays successfully even after the pact has settled', () => {
    const { ledger, pact, pacts } = harness();
    const first = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'settle-then-retry',
    });

    pacts.put(makePact({ fundingState: 'released' }));
    const replay = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'settle-then-retry',
    });

    expect(replay.duplicate).toBe(true);
    expect(replay.revision).toEqual(first.revision);
  });

  it('rejects an idempotency key that is reused for different bytes', () => {
    const { ledger, pact } = harness();
    ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'shared-key',
    });

    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V2,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'shared-key',
        }),
      'IDEMPOTENCY_KEY_REUSED',
    );
  });

  it('rejects a stale expectedRevision with the current revision in the details', () => {
    const { ledger, pact } = harness();
    ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'conflict-1',
    });

    const error = expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V2,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'conflict-2',
        }),
      'REVISION_CONFLICT',
    );
    expect(error.details).toMatchObject({ currentRevision: 1, nextRevision: 2 });
    expect(ledger.getRevisions(pact.pactId)).toHaveLength(1);
  });

  it('rejects a revision beyond the accepted policy limit', () => {
    const { ledger, pact } = harness();
    const submit = (revision: number, content: string) =>
      ledger.submitDelivery({
        pactId: pact.pactId,
        actor: FIXTURE_SELLER,
        expectedRevision: revision,
        content,
        evidence: EVIDENCE_V1,
        idempotencyKey: `limit-${revision}`,
      });

    submit(1, DELIVERY_V1);
    submit(2, DELIVERY_V2);
    submit(3, `${DELIVERY_V1}-3`);
    const error = expectCode(() => submit(4, `${DELIVERY_V1}-4`), 'REVISION_LIMIT_EXCEEDED');
    expect(error.details).toMatchObject({ revisionLimit: 3, attemptedRevision: 4 });
  });

  it('rejects a pact on a network the accepted policy does not support', () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const pact = makePact({ network: 'mainnet' });
    const ledger = new DeliveryLedger({
      pacts: new FixturePactReader([pact]),
      policies: new FixturePolicyReader([makePolicy()]),
      clock,
    });

    const error = expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'unsupported-network',
        }),
      'UNSUPPORTED_NETWORK',
    );
    expect(error.details).toMatchObject({ network: 'mainnet' });
    expect(error.status).toBe(422);
    expect(ledger.getRevisions(pact.pactId)).toHaveLength(0);
  });

  it('rejects an asset that is not allow-listed by the accepted policy', () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const pact = makePact({
      asset: {
        code: 'USDC',
        issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      },
    });
    const ledger = new DeliveryLedger({
      pacts: new FixturePactReader([pact]),
      policies: new FixturePolicyReader([makePolicy()]),
      clock,
    });

    const error = expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'unsupported-asset',
        }),
      'UNSUPPORTED_ASSET',
    );
    expect(String(error.details.asset)).toContain('USDC');
  });

  it('accepts a policy that allow-lists the issued asset', () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    const pact = makePact({ asset: { code: 'USDC', issuer } });
    const ledger = new DeliveryLedger({
      pacts: new FixturePactReader([pact]),
      policies: new FixturePolicyReader([
        makePolicy({ supportedAssets: Object.freeze([`USDC:${issuer}`]) }),
      ]),
      clock,
    });

    const result = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'issued-asset',
    });
    expect(result.duplicate).toBe(false);
  });

  it('fails closed when the accepted policy version is not available', () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const pact = makePact();
    const ledger = new DeliveryLedger({
      pacts: new FixturePactReader([pact]),
      policies: new FixturePolicyReader([makePolicy({ version: 4 })]),
      clock,
    });

    expectCode(
      () =>
        ledger.submitDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          expectedRevision: 1,
          content: DELIVERY_V1,
          evidence: EVIDENCE_V1,
          idempotencyKey: 'policy-pinned',
        }),
      'POLICY_NOT_FOUND',
    );
  });

  it('is deterministic: identical inputs on a fresh ledger produce identical receipts', () => {
    const a = harness();
    const b = harness();
    const input = {
      pactId: a.pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'deterministic',
    };

    expect(a.ledger.submitDelivery(input).revision).toEqual(
      b.ledger.submitDelivery({ ...input, pactId: b.pact.pactId }).revision,
    );
  });
});

describe('buyer approval bound to the exact revision', () => {
  function deliver(ledger: DeliveryLedger, pactId: string) {
    return ledger.submitDelivery({
      pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'approval-base',
    }).revision;
  }

  it('records an approval tied to the delivered digest', () => {
    const { ledger, pact } = harness();
    const revision = deliver(ledger, pact.pactId);

    const { approval, duplicate } = ledger.approveDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      revision: revision.revision,
      contentDigest: revision.contentDigest,
    });

    expect(duplicate).toBe(false);
    expect(approval).toMatchObject({
      revision: 1,
      contentDigest: DELIVERY_V1_DIGEST,
      buyer: FIXTURE_BUYER,
      approvedAt: FIXTURE_NOW,
    });
    expect(ledger.getSettlementApprovalState(pact.pactId).status).toBe('approved');
    expect(ledger.assertSettlementApproved(pact.pactId)).toEqual(approval);
  });

  it('is idempotent on a repeated approval', () => {
    const { ledger, pact } = harness();
    const revision = deliver(ledger, pact.pactId);
    const input = {
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      revision: revision.revision,
      contentDigest: revision.contentDigest,
    };

    const first = ledger.approveDelivery(input);
    const second = ledger.approveDelivery(input);

    expect(second.duplicate).toBe(true);
    expect(second.approval).toEqual(first.approval);
    expect(ledger.getApprovals(pact.pactId)).toHaveLength(1);
  });

  it('rejects approval from anyone other than the buyer', () => {
    const { ledger, pact } = harness();
    const revision = deliver(ledger, pact.pactId);
    const error = expectCode(
      () =>
        ledger.approveDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_SELLER,
          revision: revision.revision,
          contentDigest: revision.contentDigest,
        }),
      'BUYER_ROLE_REQUIRED',
    );
    expect(error.status).toBe(403);
  });

  it('rejects approval of a digest that is not the delivered one', () => {
    const { ledger, pact } = harness();
    const revision = deliver(ledger, pact.pactId);
    expectCode(
      () =>
        ledger.approveDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_BUYER,
          revision: revision.revision,
          contentDigest: DELIVERY_V2_DIGEST,
        }),
      'DIGEST_MISMATCH',
    );
  });

  it('rejects approval when no revision has been delivered', () => {
    const { ledger, pact } = harness();
    expectCode(
      () =>
        ledger.approveDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_BUYER,
          revision: 1,
          contentDigest: DELIVERY_V1_DIGEST,
        }),
      'REVISION_NOT_FOUND',
    );
    expect(ledger.getSettlementApprovalState(pact.pactId)).toEqual({ status: 'no_delivery' });
  });

  it('rejects approval of a revision that has already been superseded', () => {
    const { ledger, pact } = harness();
    deliver(ledger, pact.pactId);
    ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 2,
      content: DELIVERY_V2,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'superseding',
    });

    const error = expectCode(
      () =>
        ledger.approveDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_BUYER,
          revision: 1,
          contentDigest: DELIVERY_V1_DIGEST,
        }),
      'STALE_REVISION',
    );
    expect(error.details).toMatchObject({ requestedRevision: 1, latestRevision: 2 });
  });

  it('refuses to settle an approved pact once a newer revision lands', () => {
    const { ledger, pact, events } = harness();
    const revision = deliver(ledger, pact.pactId);
    ledger.approveDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      revision: revision.revision,
      contentDigest: revision.contentDigest,
    });

    ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 2,
      content: DELIVERY_V2,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'swap-after-approval',
    });

    const state = ledger.getSettlementApprovalState(pact.pactId);
    expect(state.status).toBe('approval_stale');
    const error = expectCode(() => ledger.assertSettlementApproved(pact.pactId), 'STALE_REVISION');
    expect(error.details).toMatchObject({ approvedRevision: 1, latestRevision: 2 });
    expect(events.map((event) => event.type)).toContain('delivery.approval_invalidated');
  });

  it('requires approval before settlement', () => {
    const { ledger, pact } = harness();
    deliver(ledger, pact.pactId);
    expect(ledger.getSettlementApprovalState(pact.pactId).status).toBe('awaiting_approval');
    const error = expectCode(
      () => ledger.assertSettlementApproved(pact.pactId),
      'APPROVAL_REQUIRED',
    );
    expect(error.details).toMatchObject({ approvalState: 'awaiting_approval', revision: 1 });
  });

  it('refuses settlement of an unfunded pact even if a revision was approved earlier', () => {
    const { ledger, pact, pacts } = harness();
    const revision = deliver(ledger, pact.pactId);
    ledger.approveDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      revision: revision.revision,
      contentDigest: revision.contentDigest,
    });

    pacts.put(makePact({ fundingState: 'awaiting_funding' }));
    expectCode(
      () =>
        ledger.approveDelivery({
          pactId: pact.pactId,
          actor: FIXTURE_BUYER,
          revision: revision.revision,
          contentDigest: revision.contentDigest,
        }),
      'PACT_NOT_FUNDED',
    );
  });
});

describe('due time provenance', () => {
  it('uses the canonical registry due time from the pact snapshot', () => {
    const { ledger, pact } = harness();
    const revision = ledger.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: DELIVERY_V1,
      evidence: EVIDENCE_V1,
      idempotencyKey: 'due-time',
    });
    expect(pact.dueAt).toBe(FIXTURE_DUE_AT);
    expect(revision.revision.submittedAt).toBeLessThan(pact.dueAt);
  });
});
