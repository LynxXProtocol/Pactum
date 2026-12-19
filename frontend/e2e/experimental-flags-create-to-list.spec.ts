import { test, expect, type Page } from '@playwright/test';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { installSuccessfulSorobanRpc } from './mock-soroban-success';

/**
 * Create-to-list evidence for the experimental-feature isolation (Issue #401).
 *
 * The Soroban RPC surface is the existing offline mock (create_commitment
 * returns id 42) and the backend commitments list is a stateful fixture that
 * behaves like the indexer-fed read path: empty before creation, containing
 * the created commitment once "indexed". This is the deterministic
 * counterpart to e2e/sandbox/create-commitment-sandbox.spec.ts, whose list
 * assertion depends on the backend indexer process actually running.
 *
 * Run it against both builds:
 *   # flags off (production defaults, also what CI runs)
 *   npx playwright test e2e/experimental-flags-create-to-list.spec.ts --project=chromium
 *   # flags on (the VITE_ vars are read by the webServer build and by this spec)
 *   VITE_EXPERIMENTAL_MESH=true VITE_EXPERIMENTAL_ROLLUP=true \
 *   VITE_EXPERIMENTAL_CRDT_BRIDGE=true \
 *     npx playwright test e2e/experimental-flags-create-to-list.spec.ts --project=chromium
 *
 * Expectations that differ by build:
 * - Bridge on: after a refresh with the backend unreachable, the created
 *   commitment is still listed, hydrated from the persisted CRDT cache.
 * - Bridge off (default): the same refresh shows the explicit
 *   "Failed to load commitments" state and no cached placeholder data.
 *   That is the documented compatibility change in the PR description.
 * - Mesh off: the mesh entrypoint renders its accessible disabled notice.
 */

// Deterministic test-only keypair so the Freighter mock returns a real
// signature from the connected signer. No real account or secret is involved.
const TEST_SIGNER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 21));
const MOCK_ADDRESS = TEST_SIGNER.publicKey();
const COUNTERPARTY = 'GCM5SKB5PS3ZCUXZ4GPLIBY42E63ILOT2EAIIT4UWGDFYOULCTLTRMMB';
const SHORT_ADDRESS = `${MOCK_ADDRESS.slice(0, 6)}...${MOCK_ADDRESS.slice(-4)}`;
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const COMMITMENT_ID = 42;

const bridgeEnabled = process.env.VITE_EXPERIMENTAL_CRDT_BRIDGE === 'true';
const meshEnabled = process.env.VITE_EXPERIMENTAL_MESH === 'true';

/** Freighter extension mock (same protocol as commitment-flow.spec.ts). */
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
          case 'REQUEST_CONNECTION_STATUS':
            response = { isConnected: true };
            break;
          case 'REQUEST_PUBLIC_KEY':
          case 'REQUEST_ACCESS':
            response = { publicKey: mockAddress };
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
          case 'REQUEST_ALLOWED_STATUS':
            response = { isAllowed: true };
            break;
          case 'SUBMIT_TRANSACTION':
          case 'REQUEST_SIGN_TRANSACTION': {
            const txXdr = data.transactionXdr ?? data.transaction ?? '';
            const signedXdr = await (window as any).__e2eSignFreighterTx(txXdr);
            response = {
              signedTxXdr: signedXdr,
              signedTransaction: signedXdr,
              signerAddress: mockAddress,
            };
            break;
          }
          case 'SUBMIT_BLOB':
          case 'REQUEST_SIGN_MESSAGE': {
            const mockSig = btoa(String.fromCharCode(...new Array(64).fill(42)));
            response = {
              signedBlob: mockSig,
              signedMessage: mockSig,
              signerAddress: mockAddress,
            };
            break;
          }
          default:
            return;
        }

        window.postMessage(
          {
            source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE',
            messagedId: data.messageId,
            ...response,
          },
          window.location.origin,
        );
      });
    },
    { mockAddress: MOCK_ADDRESS },
  );
}

test('create-to-list, refresh, and backend-unreachable refresh (experimental flags)', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);

  // Stateful indexer-fed list fixture.
  let indexed = false;
  let backendDown = false;
  const createdCommitment = {
    id: COMMITMENT_ID,
    issuer: MOCK_ADDRESS,
    counterparty: COUNTERPARTY,
    terms_hash: 'mock_hash_42',
    due_at: Math.floor(Date.now() / 1000) + 7 * 86400,
    status: 'Pending',
    outcome: null,
    encrypted: false,
  };

  await page.exposeFunction('__e2eSignFreighterTx', (unsignedXdr: string) => {
    const tx = TransactionBuilder.fromXDR(unsignedXdr, TESTNET_PASSPHRASE);
    tx.sign(TEST_SIGNER);
    return tx.toXDR();
  });
  await installFreighterMock(page);
  await installSuccessfulSorobanRpc(page, { commitmentId: COMMITMENT_ID });

  await page.route(/\/commitments/, async (route) => {
    if (route.request().resourceType() === 'document') {
      await route.continue();
      return;
    }
    if (backendDown) {
      await route.abort('connectionrefused');
      return;
    }
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(indexed ? [createdCommitment] : []),
      });
      return;
    }
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: COMMITMENT_ID, status: 'Created' }),
    });
  });
  await page.route('**/reputation/**', async (route) => {
    // The app itself navigates to /reputation/<address>; only API calls
    // (fetch/xhr) are fixtures, document navigations must reach the server.
    if (route.request().resourceType() === 'document') {
      await route.continue();
      return;
    }
    if (backendDown) {
      await route.abort('connectionrefused');
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        address: MOCK_ADDRESS,
        fulfilled: 0,
        late: 0,
        breached: 0,
        total: 1,
      }),
    });
  });

  const card = page.locator('#commitments-list-page .commitment-item', {
    hasText: `Commitment #${COMMITMENT_ID}`,
  });

  // ── Create ──────────────────────────────────────────────────────────────
  await page.goto('/');
  await page.locator('#hero-launch-btn').click();

  await page.getByRole('button', { name: 'Connect Wallet' }).first().click();
  await page.getByRole('button', { name: /Freighter/ }).click();
  await expect(page.getByRole('button', { name: SHORT_ADDRESS })).toBeVisible();

  // The list starts empty: the created commitment must come from the
  // create flow + indexer-fed read path, not pre-seeded data.
  await page.locator('#nav-commitments').click();
  await expect(page.locator('#page-commitments')).toHaveClass(/active/);
  await expect(card).toHaveCount(0);

  await page.locator('#nav-create').click();
  await expect(page.locator('#wizard-counterparty')).toBeVisible();
  await page.locator('#wizard-counterparty').fill(COUNTERPARTY);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#wizard-terms').fill('Create-to-list evidence terms');
  await page.getByRole('button', { name: 'Continue' }).click();
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 7);
  await page.locator('#wizard-dueat').fill(dueDate.toISOString().slice(0, 16));
  await page.locator('#wizard-submit-btn').click();

  // The indexer catches up while the transaction confirms, so the wizard's
  // post-success invalidation of ['commitments'] refetches a list that
  // already contains the new commitment (the sandbox job's 250ms indexer
  // poll is meant to provide the same ordering).
  indexed = true;
  await page.locator('#sim-modal-confirm').click();
  await page.waitForURL(/\/reputation\//, { timeout: 30_000 });

  // ── Create-to-list ──────────────────────────────────────────────────────
  await page.locator('#nav-commitments').click();
  await expect(page.locator('#page-commitments')).toHaveClass(/active/);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.badge')).toHaveText(/Pending/i);
  await testInfo.attach(`create-to-list-bridge-${bridgeEnabled ? 'on' : 'off'}`, {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  // Give the bridge (when enabled) a beat to persist the fetched list to
  // IndexedDB before refreshing; y-indexeddb writes asynchronously.
  await page.waitForTimeout(1_000);

  // ── Refresh, backend reachable ──────────────────────────────────────────
  await page.goto('/');
  await page.locator('#hero-launch-btn').click();
  await page.locator('#nav-commitments').click();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.badge')).toHaveText(/Pending/i);

  // ── Refresh, backend unreachable ────────────────────────────────────────
  backendDown = true;
  await page.goto('/');
  await page.locator('#hero-launch-btn').click();
  await page.locator('#nav-commitments').click();
  if (bridgeEnabled) {
    // Offline-first: hydrated from the persisted CRDT cache even though
    // every backend request is refused.
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card.locator('.badge')).toHaveText(/Pending/i);
  } else {
    // Production default: no cached placeholder data, explicit error state.
    await expect(page.getByText('Failed to load commitments from the backend.')).toBeVisible({
      timeout: 15_000,
    });
    await expect(card).toHaveCount(0);
  }
  await testInfo.attach(`offline-refresh-bridge-${bridgeEnabled ? 'on' : 'off'}`, {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  // ── Experimental entrypoint gate ────────────────────────────────────────
  backendDown = false;
  await page.locator('#nav-mesh').click();
  const meshGate = page.locator('[data-experimental-feature="mesh"]');
  if (meshEnabled) {
    await expect(meshGate).toHaveCount(0);
  } else {
    await expect(meshGate).toBeVisible({ timeout: 10_000 });
    await expect(meshGate).toHaveAttribute('data-state', 'disabled');
    await expect(meshGate).toContainText('VITE_EXPERIMENTAL_MESH=true');
  }
});
