import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SHOT_DIR = path.resolve(process.cwd(), '..', 'docs', 'design', 'screenshots');

test.beforeEach(async ({ page }) => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('seller agreement creation, canonical preview, share link issuance and revocation walkthrough', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/demo/pacts/seller-create/ready');
  await expect(page.getByTestId('seller-agreement-panel')).toBeVisible();
  await expect(page.getByTestId('terms-preview-empty')).toBeVisible();

  await page.screenshot({
    path: path.join(SHOT_DIR, 'seller-agreement-empty-desktop.png'),
    fullPage: true,
  });

  await page.locator('#seller-pact-title').fill('Frontend milestone & audit');
  await page.locator('#seller-pact-description').fill('Deliver audited checkout flow and accessibility report.');
  await page.locator('#seller-pact-amount').fill('350.00');
  await page.locator('#seller-pact-intended-buyer').fill('GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB43G');

  await expect(page.getByTestId('terms-preview-digest')).toHaveText(/^[0-9a-f]{64}$/);

  await page.locator('#seller-save-draft-btn').click();
  const dialog = page.getByTestId('seller-intent-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type="checkbox"]').check();
  await page.locator('#seller-confirm-intent-btn').click();

  await expect(page.getByText('Agreement draft created (v1).')).toBeVisible();

  await page.locator('#seller-issue-link-btn').click();
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type="checkbox"]').check();
  await page.locator('#seller-confirm-intent-btn').click();

  await expect(page.getByTestId('issued-share-link-box')).toBeVisible();
  await expect(page.getByTestId('issued-share-url')).toContainText('#terms=');

  await page.screenshot({
    path: path.join(SHOT_DIR, 'seller-agreement-shared-desktop.png'),
    fullPage: true,
  });

  await page.getByRole('button', { name: 'Revoke link' }).click();
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type="checkbox"]').check();
  await page.locator('#seller-confirm-intent-btn').click();
  await expect(page.getByText(/Revoked share link/)).toBeVisible();
});

test('wallet disconnected, rejected with retry, stale recovery, and 390px mobile responsive views', async ({
  page,
}) => {
  // Wallet disconnected state
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/demo/pacts/seller-create/wallet_disconnected');
  await expect(page.getByTestId('seller-agreement-panel')).toHaveAttribute(
    'data-status',
    'wallet_disconnected',
  );
  await expect(page.locator('#seller-save-draft-btn')).toBeDisabled();
  await page.screenshot({
    path: path.join(SHOT_DIR, 'seller-agreement-wallet-disconnected-mobile.png'),
    fullPage: true,
  });

  // Rejection + retry state
  await page.goto('/demo/pacts/seller-create/rejected');
  await page.locator('#seller-pact-title').fill('Retry test deliverable');
  await page.locator('#seller-pact-description').fill('Verify retry flow preserves edits.');
  await page.locator('#seller-pact-amount').fill('99');
  await page.locator('#seller-save-draft-btn').click();
  const dialog = page.getByTestId('seller-intent-dialog');
  await dialog.locator('input[type="checkbox"]').check();
  await page.locator('#seller-confirm-intent-btn').click();

  await expect(page.getByTestId('seller-error-banner')).toBeVisible();
  await page.screenshot({
    path: path.join(SHOT_DIR, 'seller-agreement-rejected-mobile.png'),
    fullPage: true,
  });

  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Agreement draft created (v1).')).toBeVisible();

  // Stale version conflict state + recovery
  await page.goto('/demo/pacts/seller-create/stale');
  await page.locator('#seller-pact-title').fill('Local draft title');
  await page.locator('#seller-pact-description').fill('Verify stale banner.');
  await page.locator('#seller-pact-amount').fill('250');
  await page.locator('#seller-save-draft-btn').click();
  await dialog.locator('input[type="checkbox"]').check();
  await page.locator('#seller-confirm-intent-btn').click();
  await expect(page.getByTestId('seller-stale-banner')).toBeVisible();
  await page.screenshot({
    path: path.join(SHOT_DIR, 'seller-agreement-stale-mobile.png'),
    fullPage: true,
  });

  // Verify no horizontal overflow on 390px narrow screen
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(hasHorizontalOverflow).toBe(false);
});
