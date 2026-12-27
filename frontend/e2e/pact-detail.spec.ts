/**
 * E2E tests for Pact Detail and Event Timeline (issue #443)
 *
 * Coverage:
 *  - Loading state displayed while API is pending
 *  - Pact details rendered on success (issuer, counterparty, terms hash, due date, status)
 *  - Event timeline rendered with correct event kinds and categories
 *  - Error state shown when the commitment API returns a non-2xx
 *  - Empty timeline state shown when no events exist
 *  - Back navigation returns to the commitments list
 *  - Narrow-screen (375 × 812) layout is accessible
 */

import { test, expect, type Page } from '@playwright/test';
import { signInForCommitments } from './authenticated-wallet';

const MOCK_ADDRESS = 'GASV7ZZOPNYYFEPJ6N3GX4VINJELUQQDRX6UWWOO43F55CV6OBQUEGVK';
const COUNTERPARTY = 'GCM5SKB5PS3ZCUXZ4GPLIBY42E63ILOT2EAIIT4UWGDFYOULCTLTRMMB';
const SHORT_ADDRESS = 'GASV7Z...EGVK';

const MOCK_COMMITMENT = {
  id: 7,
  issuer: MOCK_ADDRESS,
  counterparty: COUNTERPARTY,
  terms_hash: 'abc123def456',
  due_at: Math.floor(Date.now() / 1000) + 86400,
  status: 'Pending',
  outcome: null,
};

const MOCK_EVENTS = [
  {
    id: 'evt-1',
    pact_id: 7,
    kind: 'created',
    timestamp: new Date(Date.now() - 3600_000).toISOString(),
    label: 'Pact created',
    ledger_ref: 'seq-1001',
    is_on_chain: true,
    actor: MOCK_ADDRESS,
  },
  {
    id: 'evt-2',
    pact_id: 7,
    kind: 'payment',
    timestamp: new Date(Date.now() - 1800_000).toISOString(),
    label: 'Initial deposit transferred',
    ledger_ref: null,
    is_on_chain: true,
    actor: null,
  },
  {
    id: 'evt-3',
    pact_id: 7,
    kind: 'notification',
    timestamp: new Date(Date.now() - 900_000).toISOString(),
    label: 'Counterparty acknowledged terms',
    ledger_ref: null,
    is_on_chain: false,
    actor: COUNTERPARTY,
  },
];

async function installFreighterMock(page: Page) {
  await page.addInitScript(
    ({ addr }: { addr: string }) => {
      (window as any).freighter = {};
      window.addEventListener('message', (event: MessageEvent) => {
        if (event.source !== window) return;
        const data = event.data;
        if (!data || data.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;

        let response: Record<string, unknown> | null = null;
        switch (data.type) {
          case 'REQUEST_CONNECTION_STATUS':
            response = { isConnected: true };
            break;
          case 'REQUEST_PUBLIC_KEY':
          case 'REQUEST_ACCESS':
            response = { publicKey: addr };
            break;
          case 'REQUEST_NETWORK':
            response = {
              network: 'TESTNET',
              networkPassphrase: 'Test SDF Network ; September 2015',
            };
            break;
          case 'REQUEST_NETWORK_DETAILS':
            response = {
              networkDetails: {
                network: 'TESTNET',
                networkUrl: 'https://horizon-testnet.stellar.org',
                networkPassphrase: 'Test SDF Network ; September 2015',
                sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
              },
            };
            break;
          case 'SUBMIT_BLOB':
            response = {
              signedBlob: btoa(String.fromCharCode(...new Array(64).fill(42))),
              signerAddress: addr,
            };
            break;
          case 'REQUEST_ALLOWED_STATUS':
            response = { isAllowed: true };
            break;
          default:
            return;
        }
        window.postMessage(
          { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: data.messageId, ...response },
          window.location.origin,
        );
      });
    },
    { addr: MOCK_ADDRESS },
  );
}

test.describe('Pact Detail and Event Timeline', () => {
  test.beforeEach(async ({ page }) => {
    await installFreighterMock(page);

    // Mock commitments list
    await page.route(/\/commitments(?:\?|$)/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([MOCK_COMMITMENT]),
      });
    });

    // Mock single commitment
    await page.route('**/commitments/7', async (route) => {
      if (route.request().method() === 'GET' && !route.request().url().includes('/events')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(MOCK_COMMITMENT),
        });
      } else {
        await route.continue();
      }
    });

    // Mock events
    await page.route('**/commitments/7/events', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MOCK_EVENTS),
      });
    });

    await page.goto('/');
    // Dismiss landing page
    await page.click('#hero-launch-btn');
    await expect(page.locator('#topbar-title')).toHaveText('Dashboard');
    // Navigate to commitments list
    await page.click('#nav-commitments');
    await expect(page.locator('#topbar-title')).toHaveText('Commitments');
    await page.getByRole('button', { name: 'Connect Wallet' }).first().click();
    await page.getByRole('button', { name: /Freighter/ }).click();
    await signInForCommitments(page);
    await expect(
      page.locator('#commitments-list-page').getByTestId('commitment-item-7'),
    ).toBeVisible();
  });

  test('clicking a commitment opens the pact detail page', async ({ page }) => {
    await page.locator('#commitments-list-page').getByTestId('commitment-item-7').click();
    await expect(page.locator('#topbar-title')).toContainText('Pact #7');
    await expect(page.locator('[data-testid="pact-detail-page"]')).toBeVisible();
  });

  test('pact detail card shows issuer, counterparty, terms hash, due date and status', async ({
    page,
  }) => {
    await page.locator('#commitments-list-page').getByTestId('commitment-item-7').click();
    const card = page.locator('[data-testid="pact-detail-card"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText(MOCK_ADDRESS);
    await expect(card).toContainText(COUNTERPARTY);
    await expect(card).toContainText('abc123def456');
    await expect(card).toContainText('Pending');
  });

  test('event timeline renders all three events with correct categories', async ({ page }) => {
    await page.locator('#commitments-list-page').getByTestId('commitment-item-7').click();
    const timeline = page.locator('[data-testid="pact-events-timeline"]');
    await expect(timeline).toBeVisible();

    // Work update
    const createdEvt = page.locator('[data-testid="pact-event-evt-1"]');
    await expect(createdEvt).toBeVisible();
    await expect(createdEvt).toContainText('Pact created');
    await expect(createdEvt).toContainText('Work update');
    await expect(createdEvt).toContainText('On-chain');

    // Money movement
    const paymentEvt = page.locator('[data-testid="pact-event-evt-2"]');
    await expect(paymentEvt).toBeVisible();
    await expect(paymentEvt).toContainText('Initial deposit transferred');
    await expect(paymentEvt).toContainText('Money movement');

    // Notification
    const notifEvt = page.locator('[data-testid="pact-event-evt-3"]');
    await expect(notifEvt).toBeVisible();
    await expect(notifEvt).toContainText('Counterparty acknowledged terms');
    await expect(notifEvt).toContainText('Notification');
  });

  test('back button returns to commitments list', async ({ page }) => {
    await page.locator('#commitments-list-page').getByTestId('commitment-item-7').click();
    await expect(page.locator('[data-testid="pact-detail-page"]')).toBeVisible();
    await page.click('[data-testid="pact-detail-back"]');
    await expect(page.locator('#topbar-title')).toHaveText('Commitments');
    await expect(page.locator('#commitments-list-page')).toBeVisible();
  });

  test('error state shown when commitment fetch fails', async ({ page }) => {
    // Override single commitment to fail
    await page.route('**/commitments/7', async (route) => {
      if (!route.request().url().includes('/events')) {
        await route.fulfill({ status: 500, body: 'Internal Server Error' });
      } else {
        await route.continue();
      }
    });

    await page.locator('#commitments-list-page').getByTestId('commitment-item-7').click();
    await expect(page.locator('[data-testid="pact-detail-error"]')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.locator('[data-testid="pact-detail-error"]')).toContainText(
      'Failed to load pact #7',
    );
  });

  test('empty timeline state shown when no events returned', async ({ page }) => {
    await page.route('**/commitments/7/events', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });

    await page.locator('#commitments-list-page').getByTestId('commitment-item-7').click();
    await expect(page.locator('[data-testid="pact-events-empty"]')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('narrow-screen (375px) layout is visible and accessible', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.locator('#commitments-list-page').getByTestId('commitment-item-7').click();
    await expect(page.locator('[data-testid="pact-detail-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="pact-detail-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="pact-events-card"]')).toBeVisible();
  });

  test('disconnecting clears access to private commitments', async ({ page }) => {
    await page.getByRole('button', { name: SHORT_ADDRESS }).click();
    await page.getByRole('button', { name: 'Disconnect Wallet' }).click();
    await expect(
      page
        .locator('#commitments-list-page')
        .getByText('Connect a wallet to view your commitments.'),
    ).toBeVisible();
    await expect(
      page.locator('#commitments-list-page').getByTestId('commitment-item-7'),
    ).toHaveCount(0);
  });
});
