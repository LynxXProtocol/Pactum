import { describe, expect, it } from 'vitest';
import {
  DEMO_DISCLAIMER,
  DEMO_EMPTY_MESSAGE,
  DEMO_LOADING_MESSAGE,
  DEMO_SAFETY_CONTRACT,
  DEMO_WALLET_STATUS,
  DEMO_WALKTHROUGH_LINKS,
  applyDemoAction,
  createInitialDemoState,
  createReadyDemoState,
  dismissDemoError,
  getAvailableActions,
  getDemoSummary,
  getRoleGuidance,
  getStatusMeta,
  getWalkthroughLinks,
  parseDemoRoute,
  resetDemoState,
  selectDemoAgreement,
} from './demoEngine';
import { DEMO_AGREEMENTS } from './demoAgreements';

describe('Payment Pacts demo fixtures', () => {
  it('labels every agreement as simulated and non-financial', () => {
    expect(DEMO_AGREEMENTS.length).toBeGreaterThan(0);
    for (const agreement of DEMO_AGREEMENTS) {
      expect(agreement.simulated).toBe(true);
      expect(agreement.nonFinancial).toBe(true);
      expect(agreement.id).toMatch(/^demo-/);
    }
  });

  it('has unique ids and no money, token, or wallet-address data', () => {
    const ids = DEMO_AGREEMENTS.map((agreement) => agreement.id);
    expect(new Set(ids).size).toBe(ids.length);

    const serialized = JSON.stringify(DEMO_AGREEMENTS);
    expect(serialized).not.toMatch(/\$|\bUSD\b|\bUSDC\b|\bXLM\b|\bamount\b|\bprice\b|\bpayment\b/i);
    expect(serialized).not.toMatch(/\bG[A-Z2-7]{55}\b/);
  });

  it('declares a local-only safety contract', () => {
    expect(DEMO_SAFETY_CONTRACT).toEqual({
      simulated: true,
      usesWallet: false,
      signsTransactions: false,
      callsNetwork: false,
      touchesContract: false,
    });
  });

  it('provides clear simulated and wallet-disconnected copy', () => {
    expect(DEMO_DISCLAIMER).toMatch(/simulated/i);
    expect(DEMO_DISCLAIMER).toMatch(/no real funds/i);
    expect(DEMO_WALLET_STATUS).toMatch(/not connected/i);
    expect(DEMO_WALLET_STATUS).toMatch(/never asks/i);
    expect(DEMO_LOADING_MESSAGE).toMatch(/loading/i);
    expect(DEMO_EMPTY_MESSAGE).toMatch(/reset/i);
  });
});

describe('walkthrough links and routes', () => {
  it('exposes buyer and seller walkthrough links', () => {
    expect(getWalkthroughLinks()).toEqual({
      buyer: '/demo/pacts/buyer',
      seller: '/demo/pacts/seller',
    });
    expect(DEMO_WALKTHROUGH_LINKS).toEqual(getWalkthroughLinks());
  });

  it('parses demo routes and ignores other paths', () => {
    expect(parseDemoRoute('/demo/pacts')).toBe('buyer');
    expect(parseDemoRoute('/demo/pacts/')).toBe('buyer');
    expect(parseDemoRoute('/demo/pacts/buyer')).toBe('buyer');
    expect(parseDemoRoute('/demo/pacts/seller')).toBe('seller');
    expect(parseDemoRoute('/demo/pacts/seller/')).toBe('seller');
    expect(parseDemoRoute('/')).toBeNull();
    expect(parseDemoRoute('/reputation/abc')).toBeNull();
    expect(parseDemoRoute('/demo/pacts/unknown')).toBeNull();
  });
});

describe('demo state machine', () => {
  it('starts in a loading state and becomes ready with the first agreement selected', () => {
    const loading = createInitialDemoState('buyer');
    expect(loading.status).toBe('loading');
    expect(loading.agreements).toEqual([]);
    expect(loading.selectedId).toBeNull();

    const ready = createReadyDemoState('buyer');
    expect(ready.status).toBe('ready');
    expect(ready.agreements).toHaveLength(DEMO_AGREEMENTS.length);
    expect(ready.selectedId).toBe(DEMO_AGREEMENTS[0].id);
  });

  it('does not mutate fixture data when actions are applied', () => {
    const ready = createReadyDemoState('seller');
    const originalStatus = DEMO_AGREEMENTS[0].status;
    const next = applyDemoAction(ready, DEMO_AGREEMENTS[0].id, 'start_work');
    expect(next.agreements[0].status).toBe('in_progress');
    expect(DEMO_AGREEMENTS[0].status).toBe(originalStatus);
  });

  it('runs the seller happy path from awaiting seller to delivered', () => {
    const ready = createReadyDemoState('seller');
    const id = 'demo-copy-handoff';

    const started = applyDemoAction(ready, id, 'start_work');
    expect(started.error).toBeNull();
    expect(started.agreements.find((item) => item.id === id)?.status).toBe('in_progress');

    const delivered = applyDemoAction(started, id, 'mark_delivered');
    expect(delivered.error).toBeNull();
    expect(delivered.agreements.find((item) => item.id === id)?.status).toBe('delivered');
    expect(delivered.lastMessage).toMatch(/simulated/i);
    expect(delivered.lastMessage).toMatch(/nothing was signed/i);
  });

  it('runs the buyer happy path from delivered to completed', () => {
    const ready = createReadyDemoState('buyer');
    const id = 'demo-workshop-notes';

    const completed = applyDemoAction(ready, id, 'accept_delivery');
    expect(completed.error).toBeNull();
    expect(completed.agreements.find((item) => item.id === id)?.status).toBe('completed');
    expect(getDemoSummary(completed.agreements).completed).toBe(1);
  });

  it('supports the buyer concern and seller response loop', () => {
    const buyerReady = createReadyDemoState('buyer');
    const id = 'demo-workshop-notes';
    const disputed = applyDemoAction(buyerReady, id, 'open_concern');
    expect(disputed.agreements.find((item) => item.id === id)?.status).toBe('disputed');

    const sellerReady = { ...disputed, role: 'seller' as const };
    const redelivered = applyDemoAction(sellerReady, id, 'respond_to_concern');
    expect(redelivered.agreements.find((item) => item.id === id)?.status).toBe('delivered');

    const buyerAgain = { ...redelivered, role: 'buyer' as const };
    const accepted = applyDemoAction(buyerAgain, id, 'accept_delivery');
    expect(accepted.agreements.find((item) => item.id === id)?.status).toBe('completed');

    const reopen = applyDemoAction(buyerReady, id, 'open_concern');
    const resolved = applyDemoAction(reopen, id, 'accept_resolution');
    expect(resolved.agreements.find((item) => item.id === id)?.status).toBe('completed');
  });

  it('returns an explicit error for an invalid action and recovers on dismiss', () => {
    const ready = createReadyDemoState('buyer');
    const failed = applyDemoAction(ready, 'demo-copy-handoff', 'accept_delivery');
    expect(failed.error).toMatch(/not available/i);
    expect(failed.agreements).toEqual(ready.agreements);

    const dismissed = dismissDemoError(failed);
    expect(dismissed.error).toBeNull();
  });

  it('returns an explicit error for an unknown agreement or while loading', () => {
    const ready = createReadyDemoState('buyer');
    expect(applyDemoAction(ready, 'missing', 'accept_delivery').error).toMatch(/not found/i);

    const loading = createInitialDemoState('buyer');
    expect(applyDemoAction(loading, 'demo-copy-handoff', 'accept_delivery').error).toMatch(
      /still loading/i,
    );
  });

  it('selects agreements and rejects unknown selections', () => {
    const ready = createReadyDemoState('buyer');
    const selected = selectDemoAgreement(ready, 'demo-logo-files');
    expect(selected.selectedId).toBe('demo-logo-files');
    expect(selected.error).toBeNull();

    const missing = selectDemoAgreement(ready, 'missing');
    expect(missing.error).toMatch(/not found/i);
    expect(missing.selectedId).toBe(ready.selectedId);
  });

  it('resets to the original fixtures', () => {
    const ready = createReadyDemoState('seller');
    const changed = applyDemoAction(ready, 'demo-copy-handoff', 'start_work');
    const reset = resetDemoState('seller');
    expect(reset.agreements).toEqual(ready.agreements);
    expect(changed.agreements).not.toEqual(ready.agreements);
  });

  it('gives each role its own guidance and available actions', () => {
    expect(getRoleGuidance('buyer').title).toBe('Buyer walkthrough');
    expect(getRoleGuidance('seller').title).toBe('Seller walkthrough');
    expect(getRoleGuidance('buyer').steps.length).toBeGreaterThan(0);
    expect(getRoleGuidance('seller').steps.length).toBeGreaterThan(0);

    expect(getAvailableActions('seller', 'awaiting_seller').map((action) => action.id)).toEqual([
      'start_work',
    ]);
    expect(getAvailableActions('buyer', 'delivered').map((action) => action.id)).toEqual([
      'accept_delivery',
      'open_concern',
    ]);
    expect(getAvailableActions('buyer', 'awaiting_seller')).toEqual([]);
  });

  it('describes every status with a text label and a glyph, not colour alone', () => {
    const statuses = [
      'awaiting_seller',
      'in_progress',
      'delivered',
      'completed',
      'disputed',
    ] as const;
    for (const status of statuses) {
      const meta = getStatusMeta(status);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.icon.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeGreaterThan(0);
    }
  });
});
