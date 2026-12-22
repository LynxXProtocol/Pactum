import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SCREENSHOTS = path.resolve(process.cwd(), '..', 'docs', 'design', 'screenshots');
const SELLER = `G${'A'.repeat(55)}`;
const BUYER = `G${'B'.repeat(55)}`;
const SOURCE_TERMS = {
  title: 'Logo design sprint',
  description: 'Deliver three illustrations with one revision round.',
  amountMinor: 8000,
  currency: 'USDC',
  dueAt: '2027-01-10T00:00:00.000Z',
};

async function openDashboard(
  page: import('@playwright/test').Page,
  address: string,
  token: string,
) {
  await page.addInitScript(
    ({ address, token }) => {
      localStorage.setItem('pactum_wallet_state', JSON.stringify({ provider: 'albedo', address, networkPassphrase: 'Test SDF Network ; September 2015' }));
      sessionStorage.setItem(
        'pactum_auth_session',
        JSON.stringify({ address, token, networkPassphrase: 'Test SDF Network ; September 2015', linkedAddresses: [] }),
      );
    },
    { address, token },
  );
  await page.route('https://**', (route) => route.abort());
  await page.goto(`/reputation/${address}`);
  await expect(page.getByRole('heading', { name: 'Repeat a Payment Pact' })).toBeVisible();
}

test('seller creates repeat draft and buyer accepts the new version', async ({ page, context }) => {
  fs.mkdirSync(SCREENSHOTS, { recursive: true });
  let draftTerms = SOURCE_TERMS;
  let draftRecord: Record<string, unknown> | null = null;
  const sourcePact = {
    id: 'source-pact-1',
    seller: SELLER,
    buyer: BUYER,
    status: 'accepted',
    currentVersion: 2,
    acceptedVersion: 2,
    termsHash: 'source-hash',
    terms: {
      ...SOURCE_TERMS,
      dueAt: '2026-12-01T00:00:00.000Z',
      metadata: { privateNote: 'must not copy' },
    },
  };

  await context.route('http://localhost:3000/api/pacts**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      if (request.url().endsWith('/new-repeat-pact')) {
        await route.fulfill({ json: draftRecord });
        return;
      }
      await route.fulfill({ json: { items: [sourcePact] } });
      return;
    }
    draftTerms = JSON.parse(request.postData() ?? '{}').terms;
    draftRecord = {
      id: 'new-repeat-pact',
      seller: SELLER,
      buyer: null,
      status: 'draft',
      currentVersion: 1,
      acceptedVersion: null,
      terms: draftTerms,
    };
    await route.fulfill({
      status: 201,
      json: draftRecord,
    });
  });
  await context.route(
    'http://localhost:3000/api/pacts/new-repeat-pact/invitations',
    async (route) => {
      expect(JSON.parse(route.request().postData() ?? '{}')).toEqual({ intendedBuyer: BUYER });
      await route.fulfill({
        status: 201,
        json: { token: 'one-time-invite-token', invitation: { version: 1 } },
      });
    },
  );
  await context.route(
    'http://localhost:3000/api/pacts/invitations/one-time-invite-token',
    async (route) => {
      await route.fulfill({
        json: {
          invitationId: 'inv-1',
          pactId: 'new-repeat-pact',
          version: 1,
          seller: SELLER,
          intendedBuyer: BUYER,
          terms: draftTerms,
          expiresAt: '2027-01-01T00:00:00.000Z',
        },
      });
    },
  );
  await context.route(
    'http://localhost:3000/api/pacts/invitations/one-time-invite-token/accept',
    async (route) => {
      expect(JSON.parse(route.request().postData() ?? '{}')).toEqual({ expectedVersion: 1 });
      draftRecord = {
        ...draftRecord,
        buyer: BUYER,
        status: 'accepted',
        acceptedVersion: 1,
      };
      await route.fulfill({
        json: {
          id: 'new-repeat-pact',
          seller: SELLER,
          buyer: BUYER,
          status: 'accepted',
          currentVersion: 1,
          acceptedVersion: 1,
          terms: draftTerms,
        },
      });
    },
  );

  await openDashboard(page, SELLER, 'seller-session');
  const panel = page.locator('.repeat-pacts-panel');
  await expect(panel).toContainText('Logo');
  await panel.getByRole('button', { name: 'Repeat' }).click();
  await expect(panel.getByLabel('Title')).toHaveValue(SOURCE_TERMS.title);
  await expect(panel.getByLabel('Public delivery summary')).toHaveValue(SOURCE_TERMS.description);
  await expect(panel.getByLabel('Amount (minor units)')).toHaveValue(
    String(SOURCE_TERMS.amountMinor),
  );
  await expect(panel).not.toContainText('must not copy');
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.screenshot({ path: path.join(SCREENSHOTS, 'repeat-client-pact-mobile.png') });
  await page.setViewportSize({ width: 1280, height: 900 });
  await panel.screenshot({ path: path.join(SCREENSHOTS, 'repeat-client-pact-desktop.png') });
  await panel.getByLabel('Title').fill('A new job for the same buyer');
  await panel.getByRole('button', { name: 'Create new pact draft' }).click();
  await expect(panel).toContainText('terms version v1');
  await expect(draftTerms.title).toBe('A new job for the same buyer');
  await panel.getByRole('button', { name: 'Create buyer invitation' }).click();
  await expect(panel.getByLabel('Share this one-time invitation link')).toBeVisible();

  const buyerPage = await context.newPage();
  await openDashboard(buyerPage, BUYER, 'buyer-session');
  await buyerPage.goto(`/reputation/${SELLER}?pactInvite=one-time-invite-token`);
  const invite = buyerPage.locator('.repeat-pacts-panel');
  await expect(invite.getByRole('heading', { name: 'Review repeat-client pact' })).toBeVisible();
  await expect(buyerPage).not.toHaveURL(/pactInvite=/);
  await expect(invite).toContainText('Terms version');
  await expect(invite).toContainText('A new job for the same buyer');
  await invite.getByRole('button', { name: 'Accept pact terms' }).click();
  await expect(invite).toContainText('Terms version 1 accepted.');
  await expect(invite).toContainText('Funding required');
  await expect(invite).toContainText('No escrow or payment operation is available');
  await page.bringToFront();
  await panel.getByRole('button', { name: 'Refresh acceptance status' }).click();
  await expect(panel).toContainText('Buyer accepted version v1');
  await expect(panel).toContainText('does not expose a funding operation');
});
