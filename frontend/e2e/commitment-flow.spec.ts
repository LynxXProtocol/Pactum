import { test, expect, type Page } from '@playwright/test';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { installSuccessfulSorobanRpc } from './mock-soroban-success';

// Deterministic test-only keypair so the Freighter mock returns a real
// signature from the connected signer. No real account or secret is involved.
const TEST_SIGNER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 21));
const MOCK_ADDRESS = TEST_SIGNER.publicKey();
const COUNTERPARTY = 'GCM5SKB5PS3ZCUXZ4GPLIBY42E63ILOT2EAIIT4UWGDFYOULCTLTRMMB';
const SHORT_ADDRESS = `${MOCK_ADDRESS.slice(0, 6)}...${MOCK_ADDRESS.slice(-4)}`;
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

async function installFreighterMock(page: Page) {
  await page.addInitScript(
    ({ mockAddress }: any) => {
      (window as any).freighter = {};
      window.addEventListener('message', async (event: MessageEvent) => {
        if (event.source !== window) return;
        const data = event.data;
        if (!data || data.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;

        let response: Record<string, unknown> | null = null;
        switch (data.type) {
          case 'REQUEST_CONNECTION_STATUS': response = { isConnected: true }; break;
          case 'REQUEST_PUBLIC_KEY':
          case 'REQUEST_ACCESS':            response = { publicKey: mockAddress }; break;
          case 'REQUEST_NETWORK':
            response = { network: 'TESTNET', networkPassphrase: 'Test SDF Network ; September 2015' };
            break;
          case 'REQUEST_NETWORK_DETAILS':
            response = { networkDetails: { network: 'TESTNET', networkUrl: 'https://horizon-testnet.stellar.org', networkPassphrase: 'Test SDF Network ; September 2015', sorobanRpcUrl: 'https://soroban-testnet.stellar.org' } };
            break;
          case 'REQUEST_ALLOWED_STATUS': response = { isAllowed: true }; break;
          default: return;
        }
        window.postMessage({ source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: data.messageId, ...response }, window.location.origin);
      });
    },
    { mockAddress: MOCK_ADDRESS },
  );
}

/**
 * Mock all Soroban RPC JSON-RPC calls to avoid hitting the real testnet.
 * This intercepts getAccount, simulateTransaction, sendTransaction, and getTransaction.
 */
async function mockSorobanRpc(page: Page) {
  await page.route('**/soroban*', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') {
      await route.continue();
      return;
    }

    let parsed: { id?: number | string; method?: string } | undefined;
    try {
      parsed = request.postDataJSON();
    } catch {
      // Malformed/non-JSON body: fall through and let the "unknown method" branch continue it.
    }

    const method = parsed?.method;
    const id = parsed?.id ?? 1;

    if (method === 'getAccount') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            id: MOCK_ADDRESS,
            sequence: '1234567890',
          },
        }),
      });
      return;
    }

    if (method === 'simulateTransaction') {
      // Every simulateTransaction call shares this one canned response regardless of which
      // contract method is being simulated -- that includes fetchArbitrator()'s `get_arbitrator`
      // read (submitCreateCommitment needs it for resolver_address), which does
      // `Address.fromString(String(scValToNative(retval)))` and throws on anything that isn't a
      // syntactically valid G... address. Encodes MOCK_ADDRESS as an ScVal Address so that -- and
      // get_reputation's unrelated, already-tolerant field lookups -- both decode without error.
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            transactionData: '',
            minResourceFee: '100',
            latestLedger: 4198984,
            cost: { cpuInsns: '123194', memBytes: '65536' },
            events: [],
            results: [
              {
                auth: [],
                xdr: 'AAAAEgAAAAAAAAAAJV/nLntxgpHp83Zr8qhqSLpCA439S1nO5sveir5wYUI=',
              },
            ],
          },
        }),
      });
      return;
    }

    if (method === 'sendTransaction') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
            status: 'PENDING',
            latestLedger: 4198984,
          },
        }),
      });
      return;
    }

    if (method === 'getTransaction') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            status: 'SUCCESS',
            latestLedger: 4198986,
            latestLedgerCloseTime: Math.floor(Date.now() / 1000),
            oldestLedger: 4190000,
            oldestLedgerCloseTime: Math.floor(Date.now() / 1000) - 1000,
            envelopeXdr: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
            resultXdr: 'AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAA=',
            resultMetaXdr: 'AAAAAAAAAAAAAAAAAAAAAA==',
            returnValue: { type: 'i128', lo: 3, hi: 0 },
          },
        }),
      });
      return;
    }

    // Fall through for unknown methods
    await route.continue();
  });
}

test.beforeEach(async ({ page }) => {
  await page.exposeFunction('__e2eSignFreighterTx', (unsignedXdr: string) => {
    const tx = TransactionBuilder.fromXDR(unsignedXdr, TESTNET_PASSPHRASE);
    tx.sign(TEST_SIGNER);
    return tx.toXDR();
  });
  await installFreighterMock(page);

  await page.route('**/reputation/**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ address: MOCK_ADDRESS, fulfilled: 1, late: 0, breached: 0, total: 1 }),
    });
  });

  await page.route('**/commitments*', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { id: 1, issuer: MOCK_ADDRESS, counterparty: COUNTERPARTY, terms_hash: 'mock_hash', due_at: Date.now() / 1000 + 86400, status: 'Pending', outcome: null },
      ]),
    });
  });

  await page.goto('/');
  // `isVisible()` doesn't auto-wait, so it can read the DOM before the landing page has
  // hydrated and race to false on a slower load — `click()`'s own actionability wait is the
  // reliable way to land on this always-present button.
  await page
    .getByRole('button', { name: /launch app/i })
    .first()
    .click();
});

test('critical user journey: connect wallet -> create commitment -> view dashboard', async ({ page }) => {
  await page.getByRole('button', { name: 'Connect Wallet' }).click();
  await page.getByRole('button', { name: /Freighter/ }).click();
  // The connected-wallet button (above) is WalletConnectButton's own indicator of connected
  // state — it never renders literal "Connected" text, so that assertion never matched anything.
  await expect(page.getByRole('button', { name: SHORT_ADDRESS })).toBeVisible();
}

test('critical user journey: connect wallet -> create commitment -> view dashboard', async ({
  page,
}) => {
  await mockSorobanRpc(page);

  await page.click('#hero-launch-btn');
  await expect(page.locator('#topbar-title')).toHaveText('Dashboard');

  await page.click('#nav-create');
  await expect(page.locator('.section-title').filter({ hasText: 'Create Commitment' })).toBeVisible();

  await page.locator('#wizard-counterparty').fill(COUNTERPARTY);
  await page.getByRole('button', { name: 'Continue' }).click();

  // Submitting runs the full mocked chain round-trip (simulate -> sign ->
  // send -> confirm); on confirmation App.onSuccess auto-navigates to
  // Reputation (/reputation/<address>).
  await page.waitForURL(/\/reputation\//, { timeout: 30_000 });

  const futureDate = new Date();
  futureDate.setDate(futureDate.getDate() + 7);
  const dateString = futureDate.toISOString().slice(0, 16);
  await page.locator('#wizard-dueat').fill(dateString);

  const submitBtn = page.locator('#page-create').getByRole('button', { name: 'Create Commitment' });
  await expect(submitBtn).toBeEnabled();

  await page.click('#nav-commitments');
  await expect(page.locator('#topbar-title')).toHaveText('Commitments');
  await expect(page.locator('#commitments-list-page')).toBeVisible();
  await expect(page.locator('#commitments-list-page .commitment-item')).toHaveCount(1);
  await expect(page.locator('#commitments-list-page')).toContainText(MOCK_ADDRESS);
});

test('form validation errors appear on bad input', async ({ page }) => {
  // beforeEach already lands on the dashboard (via its own Launch App click), so there's no
  // landing page left to launch from here.
  await page.click('#nav-create');

  await page.locator('#wizard-counterparty').fill('not-a-valid-address');
  await expect(page.locator('.form-error').first()).toBeVisible();

  await page.locator('#wizard-counterparty').fill('');
  const continueBtn = page.getByRole('button', { name: 'Continue' });
  await expect(continueBtn).toBeEnabled();
  await continueBtn.click();
  await expect(page.locator('.form-error').first()).toBeVisible();
});
