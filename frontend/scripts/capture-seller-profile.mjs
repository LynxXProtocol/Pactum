/**
 * Responsive walkthrough + screenshot capture for PACT-123 / issue #455.
 *
 * Serves deterministic mock responses for `GET /reputation/:address/paid-history`
 * and `GET /reputation/:address` so no backend or wallet is required. Run the host
 * and dashboard remote previews first:
 *
 *   frontend-dashboard-remote: npm run preview   (http://localhost:5174)
 *   frontend:                  npm run preview   (http://localhost:5173)
 *   frontend:                  node scripts/capture-seller-profile.mjs
 *
 * Uses the locally installed Microsoft Edge through Playwright so no extra browser
 * download is needed. Output goes to docs/design/screenshots/seller-profile-*.png.
 */
import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(HERE, '../../docs/design/screenshots');
const HOST = process.env.SELLER_PROFILE_HOST_URL || 'http://localhost:5173';

const SELLER = 'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR';
const addressVariant = (lastChar) => `${SELLER.slice(0, -1)}${lastChar}`;
const ADDRESS = {
  eligible: SELLER,
  repeatedCap: addressVariant('A'),
  insufficient: addressVariant('B'),
  empty: addressVariant('C'),
  legacyOnly: addressVariant('D'),
  rejected: addressVariant('E'),
  unavailable: addressVariant('Z'),
};

const BASE_REQUIREMENTS = {
  minimumQualifyingCompletedPacts: 3,
  minimumDistinctCounterparties: 2,
  maxCountedPactsPerCounterparty: 2,
};
const EMPTY_CATEGORIES = {
  paid: 0,
  late: 0,
  splitResolved: 0,
  refunded: 0,
  disputed: 0,
  cancelled: 0,
  legacy: 0,
};
const EMPTY_QUALIFYING = {
  total: 0,
  paidOnTime: 0,
  late: 0,
  splitResolved: 0,
  distinctCounterparties: 0,
  repeatedCounterpartyExcluded: 0,
};

function summary(subject, overrides = {}) {
  return {
    policyVersion: 'pact-005.v1',
    subject,
    eligible: false,
    reasonCodes: [],
    requirements: { ...BASE_REQUIREMENTS },
    categories: { ...EMPTY_CATEGORIES },
    qualifying: { ...EMPTY_QUALIFYING },
    diagnostics: {
      inputRecords: 0,
      acceptedRecords: 0,
      rejectedRecords: 0,
      duplicateRecordsIgnored: 0,
      rejectionReasons: {},
    },
    ...overrides,
  };
}

const INSUFFICIENT_REASONS = [
  'insufficient_qualifying_history',
  'insufficient_distinct_counterparties',
];

const SCENARIOS = {
  eligible: {
    address: ADDRESS.eligible,
    summary: summary(ADDRESS.eligible, {
      eligible: true,
      categories: { ...EMPTY_CATEGORIES, paid: 4 },
      qualifying: {
        total: 4,
        paidOnTime: 4,
        late: 0,
        splitResolved: 0,
        distinctCounterparties: 3,
        repeatedCounterpartyExcluded: 0,
      },
      diagnostics: {
        inputRecords: 4,
        acceptedRecords: 4,
        rejectedRecords: 0,
        duplicateRecordsIgnored: 0,
        rejectionReasons: {},
      },
    }),
    legacy: { address: ADDRESS.eligible, fulfilled: 5, late: 2, breached: 1, total: 8 },
  },
  repeatedCap: {
    address: ADDRESS.repeatedCap,
    summary: summary(ADDRESS.repeatedCap, {
      eligible: true,
      categories: { ...EMPTY_CATEGORIES, paid: 6 },
      qualifying: {
        total: 3,
        paidOnTime: 3,
        late: 0,
        splitResolved: 0,
        distinctCounterparties: 2,
        repeatedCounterpartyExcluded: 3,
      },
      diagnostics: {
        inputRecords: 6,
        acceptedRecords: 6,
        rejectedRecords: 0,
        duplicateRecordsIgnored: 0,
        rejectionReasons: {},
      },
    }),
    legacy: { address: ADDRESS.repeatedCap, fulfilled: 7, late: 1, breached: 0, total: 8 },
    projection: {
      uncertainty: {
        level: 'moderate',
        factors: [
          'at_completion_threshold',
          'at_counterparty_threshold',
          'counterparty_cap_applied',
          'identity_diversity_unverified',
        ],
        qualifyingCompletionsNeeded: 0,
        distinctCounterpartiesNeeded: 0,
        countedExcludedByCap: 3,
      },
    },
  },
  empty: {
    address: ADDRESS.empty,
    summary: summary(ADDRESS.empty, { reasonCodes: [...INSUFFICIENT_REASONS] }),
    legacy: null,
  },
  legacyOnly: {
    address: ADDRESS.legacyOnly,
    summary: summary(ADDRESS.legacyOnly, {
      reasonCodes: [...INSUFFICIENT_REASONS],
      categories: { ...EMPTY_CATEGORIES, legacy: 3 },
      diagnostics: {
        inputRecords: 3,
        acceptedRecords: 3,
        rejectedRecords: 0,
        duplicateRecordsIgnored: 0,
        rejectionReasons: {},
      },
    }),
    legacy: { address: ADDRESS.legacyOnly, fulfilled: 3, late: 0, breached: 0, total: 3 },
  },
  unavailable: {
    address: ADDRESS.unavailable,
    failStatus: 503,
    summary: null,
    legacy: null,
  },
};

function digestFor(subject) {
  return Buffer.from(subject).toString('hex').padEnd(64, '0').slice(0, 64);
}

function buildPaidHistoryBody(scenario, { stale = false, refreshCount } = {}) {
  const base = structuredClone(scenario.summary);
  if (!scenario.projection) return base;
  const projectedAt = stale
    ? new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString()
    : new Date(Date.now() - 60 * 60 * 1000).toISOString();
  return {
    ...base,
    projectionVersion: 'pact-119.v1',
    uncertainty: structuredClone(scenario.projection.uncertainty),
    digest: digestFor(scenario.summary.subject),
    projectedAt,
    stale: stale || (refreshCount ?? 0) > 0,
  };
}

async function json(route, status, body) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: body === null ? '' : JSON.stringify(body),
  });
}

async function installRoutes(page, scenario, options = {}) {
  const state = { paidCalls: 0, failAfterFirstLoad: options.failAfterFirstLoad ?? false };
  await page.route('**/reputation/**', async (route) => {
    // The host's own document routes include `/reputation/:address`; only intercept API
    // calls (default API ports 3000 and 4000), never the page navigation itself.
    if (route.request().resourceType() === 'document') {
      await route.continue();
      return;
    }
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    const isPaidHistory = pathname.endsWith('/paid-history');
    if (isPaidHistory) {
      state.paidCalls += 1;
      if (scenario.failStatus) {
        await json(route, scenario.failStatus, { error: 'temporarily unavailable' });
        return;
      }
      if (state.failAfterFirstLoad && state.paidCalls > 1) {
        await json(route, 503, { error: 'temporarily unavailable' });
        return;
      }
      await json(
        route,
        200,
        buildPaidHistoryBody(scenario, {
          stale: options.stale ?? false,
          refreshCount: state.paidCalls - 1,
        }),
      );
      return;
    }
    if (/^\/reputation\/[^/]+$/.test(pathname)) {
      if (!scenario.legacy) {
        await json(route, 404, { error: 'not found' });
        return;
      }
      await json(route, 200, scenario.legacy);
      return;
    }
    await json(route, 404, { error: 'not found' });
  });
  return state;
}

async function waitForPanel(page, state) {
  await page.waitForSelector(`[data-state="${state}"]`, { timeout: 30_000 });
  await page.waitForTimeout(250);
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  if (metrics.documentWidth > metrics.viewport + 1) {
    throw new Error(
      `${label}: horizontal overflow (${metrics.documentWidth}px > ${metrics.viewport}px)`,
    );
  }
  console.log(`  no horizontal overflow at ${metrics.viewport}px viewport`);
}

async function captureSellerPage(browser, scenario, options) {
  const context = await browser.newContext({
    viewport: options.viewport,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await installRoutes(page, scenario, options);
  await page.goto(`${HOST}/seller/${scenario.address}`, { waitUntil: 'domcontentloaded' });
  await waitForPanel(page, options.expectedState ?? 'ready');
  if (options.afterReady) await options.afterReady(page);
  await assertNoHorizontalOverflow(page, options.name);
  await page.screenshot({ path: path.join(OUT_DIR, `${options.name}.png`), fullPage: true });
  console.log(`saved ${options.name}.png`);
  await context.close();
}

async function captureWalletDisconnected(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(`${HOST}/seller`, { waitUntil: 'domcontentloaded' });
  await waitForPanel(page, 'wallet-disconnected');
  await assertNoHorizontalOverflow(page, 'seller-profile-wallet-disconnected-mobile');
  await page.screenshot({
    path: path.join(OUT_DIR, 'seller-profile-wallet-disconnected-mobile.png'),
    fullPage: true,
  });
  console.log('saved seller-profile-wallet-disconnected-mobile.png');
  await context.close();
}

async function captureDashboardRemote(browser) {
  const scenario = SCENARIOS.repeatedCap;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await installRoutes(page, scenario);
  await page.route('**/commitments**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: '[]',
    }),
  );
  await page.route('**/api/v1/proofs/**', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: '{"success":false}',
    }),
  );
  await page.goto(`${HOST}/reputation/${scenario.address}`, { waitUntil: 'domcontentloaded' });
  const panel = page.locator('[data-dashboard-section="seller-profile"]');
  await panel.waitFor({ timeout: 30_000 });
  await panel.locator('[data-state="ready"]').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(300);
  await assertNoHorizontalOverflow(page, 'seller-profile-dashboard-remote-desktop');
  // The dashboard topbar is sticky and would overlap the top of a scrolled element
  // screenshot; hide it for this panel-only capture.
  await page.addStyleTag({ content: '.topbar { display: none !important; }' });
  await panel.screenshot({
    path: path.join(OUT_DIR, 'seller-profile-dashboard-remote-desktop.png'),
  });
  console.log('saved seller-profile-dashboard-remote-desktop.png');
  await context.close();
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    await captureSellerPage(browser, SCENARIOS.eligible, {
      name: 'seller-profile-eligible-desktop',
      viewport: { width: 1440, height: 1000 },
    });
    await captureSellerPage(browser, SCENARIOS.eligible, {
      name: 'seller-profile-eligible-mobile',
      viewport: { width: 390, height: 844 },
    });
    await captureSellerPage(browser, SCENARIOS.repeatedCap, {
      name: 'seller-profile-repeated-cap-desktop',
      viewport: { width: 1440, height: 1000 },
    });
    await captureSellerPage(browser, SCENARIOS.repeatedCap, {
      name: 'seller-profile-stale-desktop',
      viewport: { width: 1440, height: 1000 },
      stale: true,
    });
    await captureSellerPage(browser, SCENARIOS.empty, {
      name: 'seller-profile-empty-desktop',
      viewport: { width: 1440, height: 1000 },
    });
    await captureSellerPage(browser, SCENARIOS.legacyOnly, {
      name: 'seller-profile-legacy-only-desktop',
      viewport: { width: 1440, height: 1000 },
    });
    await captureSellerPage(browser, SCENARIOS.eligible, {
      name: 'seller-profile-refresh-failure-desktop',
      viewport: { width: 1440, height: 1000 },
      failAfterFirstLoad: true,
      afterReady: async (page) => {
        await page.getByRole('button', { name: 'Refresh seller profile' }).click();
        await page.waitForSelector('[data-state-banner="refresh-error"]', { timeout: 15_000 });
        await page.waitForTimeout(150);
      },
    });
    await captureSellerPage(browser, SCENARIOS.unavailable, {
      name: 'seller-profile-error-mobile',
      viewport: { width: 390, height: 844 },
      expectedState: 'error',
    });
    await captureWalletDisconnected(browser);
    await captureDashboardRemote(browser);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
