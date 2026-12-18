import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SHOT_DIR = path.resolve(process.cwd(), '..', 'docs', 'design', 'screenshots');

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function openFlow(page: Page, query: string) {
  await page.goto(`/design/payment-pacts?${query}`);
  await expect(page.locator('#pact-device-frame')).toBeVisible();
}

async function expectScreen(page: Page, screenId: string) {
  await expect(page.locator('#pact-device-frame')).toHaveAttribute('data-screen', screenId);
}

test.beforeEach(async ({ page }) => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('mobile navigation reaches the flow and the buyer happy path completes', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Get Started' }).click();
  await expect(page.locator('#topbar-title')).toHaveText('Dashboard');

  // Mobile drawer navigation at 390px.
  await page.locator('.hamburger-btn').click();
  await page.locator('#nav-mobile-flows').click();
  await expect(page.locator('.pact-h2')).toContainText('Payment Pacts');
  await expectScreen(page, 'buyer-create');

  // Create
  await page.locator('#pact-title').fill('Mobile flow fixture');
  await page.locator('#pact-primary-action').click();
  await expect(page.getByText('Pact created. Share the offer with the seller.')).toBeVisible();
  await expectScreen(page, 'buyer-wait-accept');

  // Linked screen: seller accept
  await page.locator('[data-link-screen="seller-accept"]').click();
  await expectScreen(page, 'seller-accept');
  await page.locator('#pact-primary-action').click();
  await expect(page.getByText('Offer accepted. Waiting for the buyer to fund escrow.')).toBeVisible();
  await expectScreen(page, 'seller-wait-fund');

  // Linked screen: buyer fund
  await page.locator('[data-link-screen="buyer-fund"]').click();
  await expectScreen(page, 'buyer-fund');
  await page.locator('#pact-primary-action').click();
  await expect(page.getByText('Escrow funded. The seller can now deliver.')).toBeVisible();
  await expectScreen(page, 'buyer-wait-submit');

  // Linked screen: seller submit
  await page.locator('[data-link-screen="seller-submit"]').click();
  await expectScreen(page, 'seller-submit');
  await page.locator('#pact-note').fill('Delivered final files and source bundle.');
  await page.locator('#pact-primary-action').click();
  await expect(page.getByText('Delivery submitted. Waiting for the buyer to approve.')).toBeVisible();
  await expectScreen(page, 'seller-wait-approve');

  // Linked screen: buyer approve
  await page.locator('[data-link-screen="buyer-approve"]').click();
  await expectScreen(page, 'buyer-approve');
  await page.locator('#pact-primary-action').click();
  await expect(page.getByText('Payment released to the seller.')).toBeVisible();
  await expectScreen(page, 'buyer-approved');
  await expect(page.locator('.pact-lead')).toContainText('You approved the delivery.');
  await expect(page.locator('.pact-pact-head .pact-chip')).toHaveText('Approved');
});

test('reject, refund and dispute paths expose explicit success and failure handling', async ({ page }) => {
  // Seller declines an offer.
  await openFlow(page, 'role=seller&screen=seller-accept&scenario=ready');
  await page.locator('#pact-reject-action').click();
  await expectScreen(page, 'seller-rejected');
  await expect(page.getByText('Offer declined. No funds moved.')).toBeVisible();

  // Refund is blocked before the deadline, then unlocks in the expired state.
  await openFlow(page, 'role=buyer&screen=buyer-wait-submit&scenario=ready');
  await page.locator('[data-link-screen="buyer-refund"]').click();
  await expectScreen(page, 'buyer-refund');
  await expect(page.locator('#pact-primary-action')).toBeDisabled();
  await expect(page.locator('.pact-gate-hint')).toContainText(
    'Refund unlocks after the delivery deadline passes.',
  );
  await page.locator('[data-scenario="expired"]').click();
  await expect(page.locator('.pact-banner.tone-warning')).toContainText(
    'The delivery deadline has passed.',
  );
  await page.locator('#pact-primary-action').click();
  await expectScreen(page, 'buyer-refunded');
  await expect(page.getByText('Escrow refunded to the buyer.')).toBeVisible();

  // Dispute requires a reason, then succeeds.
  await openFlow(page, 'role=buyer&screen=buyer-dispute&scenario=ready');
  await page.locator('#pact-primary-action').click();
  await expect(page.getByText('Explain why this pact is disputed.')).toBeVisible();
  await expect(page.locator('.pact-code')).toHaveText('INVALID_INPUT');
  await page.locator('#pact-dispute-reason').fill('The delivered files missed the dark variant.');
  await page.locator('#pact-primary-action').click();
  await expectScreen(page, 'buyer-disputed');
  await expect(page.getByText('Dispute opened. Escrow stays locked until an arbitrator resolves it.')).toBeVisible();

  // Seller can dispute from the submitted screen too.
  await openFlow(page, 'role=seller&screen=seller-dispute&scenario=ready');
  await page.locator('#pact-dispute-reason').fill('Buyer will not respond after delivery.');
  await page.locator('#pact-primary-action').click();
  await expectScreen(page, 'seller-disputed');
});

test('pending, expired, rejected, unavailable, keyboard and wallet states are visible', async ({ page }) => {
  await openFlow(page, 'role=buyer&screen=buyer-create&scenario=ready');

  await page.locator('[data-scenario="pending"]').click();
  await expect(page.locator('.pact-banner.tone-pending')).toContainText('Pending confirmation');
  await expect(page.locator('#pact-primary-action')).toBeDisabled();
  await expect(page.locator('#pact-primary-action')).toContainText('Pending confirmation');

  await page.locator('[data-scenario="expired"]').click();
  await expect(page.locator('.pact-banner.tone-warning')).toContainText(
    'The previous offer expired. Create a new offer to continue.',
  );
  // Creating a new offer stays available after an earlier offer expired.
  await expect(page.locator('#pact-primary-action')).toBeEnabled();

  await page.locator('[data-scenario="rejected"]').click();
  const rejectedBanner = page.locator('.pact-banner.tone-danger', { hasText: 'Action rejected' });
  await expect(rejectedBanner).toBeVisible();
  await expect(page.locator('#pact-primary-action')).toBeDisabled();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(rejectedBanner).toHaveCount(0);
  await expect(page.locator('#pact-primary-action')).toBeEnabled();

  await page.locator('[data-scenario="unavailable"]').click();
  const unavailableBanner = page.locator('.pact-banner.tone-danger', {
    hasText: 'Payment Pacts is unavailable',
  });
  await expect(unavailableBanner).toBeVisible();
  await page.getByRole('button', { name: 'Retry connection' }).click();
  await expect(unavailableBanner).toHaveCount(0);

  await page.locator('[data-scenario="keyboard"]').click();
  await expect(page.locator('.pact-keyboard')).toBeVisible();
  await expect(page.getByText('Keyboard open — the primary action stays above the keyboard.')).toBeVisible();
  await expect(page.locator('#pact-title')).toBeFocused();

  // Disconnected wallet blocks the action but keeps read-only details visible.
  await page.locator('[data-scenario="ready"]').click();
  await page.locator('.pact-wallet-btn').click();
  await expect(page.locator('.pact-banner.tone-warning', { hasText: 'Wallet disconnected' })).toBeVisible();
  await expect(page.locator('#pact-primary-action')).toBeDisabled();
  await expect(page.locator('#pact-primary-action')).toHaveAttribute('aria-describedby', 'pact-gate-hint');

  // Disconnected wallet message overrides the action hint.
  await expect(page.locator('.pact-gate-hint')).toContainText('Connect your wallet');

  // Reconnect, then verify inline validation on bad input.
  await page.locator('.pact-wallet-btn').click();
  await page.locator('#pact-title').fill('');
  await page.locator('#pact-primary-action').click();
  await expect(page.getByText('Enter a clear pact title.')).toBeVisible();
  await expect(page.locator('.pact-code')).toHaveText('INVALID_INPUT');

  // Expired screen on seller accept disables the accept action.
  await openFlow(page, 'role=seller&screen=seller-accept&scenario=expired');
  await expect(page.locator('.pact-banner.tone-warning')).toContainText('Expired');
  await expect(page.locator('#pact-primary-action')).toBeDisabled();
  await expect(page.locator('.pact-gate-hint')).toContainText('The acceptance deadline has passed.');
});

test('captures responsive screenshots for the reference doc', async ({ page }) => {
  const shots: Array<{ name: string; query: string; before?: (p: Page) => Promise<void> }> = [
    { name: 'buyer-create-keyboard', query: 'role=buyer&screen=buyer-create&scenario=keyboard' },
    { name: 'buyer-create-unavailable', query: 'role=buyer&screen=buyer-create&scenario=unavailable' },
    { name: 'seller-accept', query: 'role=seller&screen=seller-accept&scenario=ready' },
    { name: 'seller-accept-rejected', query: 'role=seller&screen=seller-accept&scenario=rejected' },
    { name: 'buyer-fund-pending', query: 'role=buyer&screen=buyer-fund&scenario=pending' },
    { name: 'seller-submit', query: 'role=seller&screen=seller-submit&scenario=ready' },
    { name: 'buyer-approve', query: 'role=buyer&screen=buyer-approve&scenario=ready' },
    { name: 'buyer-refund-expired', query: 'role=buyer&screen=buyer-refund&scenario=expired' },
    { name: 'buyer-dispute', query: 'role=buyer&screen=buyer-dispute&scenario=ready' },
    {
      name: 'buyer-wait-accept-wallet-disconnected',
      query: 'role=buyer&screen=buyer-wait-accept&scenario=ready&wallet=disconnected',
    },
    {
      name: 'buyer-approved',
      query: 'role=buyer&screen=buyer-approve&scenario=ready',
      before: async (p) => {
        await p.locator('#pact-primary-action').click();
        await expectScreen(p, 'buyer-approved');
      },
    },
  ];

  for (const shot of shots) {
    await openFlow(page, shot.query);
    if (shot.before) await shot.before(page);
    // Focus can scroll the page; reset so the whole device frame is captured.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('#pact-device-frame').screenshot({
      path: path.join(SHOT_DIR, `${shot.name}.png`),
    });
  }

  // Mobile page view: controls and screen stack cleanly at 390px.
  await openFlow(page, 'role=buyer&screen=buyer-create&scenario=ready');
  await page.screenshot({ path: path.join(SHOT_DIR, 'flow-page-mobile.png'), fullPage: true });

  // Desktop page view: device and side reference sit side by side.
  await page.setViewportSize({ width: 1280, height: 900 });
  await openFlow(page, 'role=buyer&screen=buyer-approve&scenario=ready');
  await expect(page.locator('.pact-side')).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, 'flow-page-desktop.png'), fullPage: true });

  for (const shot of [...shots, { name: 'flow-page-mobile' }, { name: 'flow-page-desktop' }]) {
    expect(fs.existsSync(path.join(SHOT_DIR, `${shot.name}.png`))).toBe(true);
  }
});
