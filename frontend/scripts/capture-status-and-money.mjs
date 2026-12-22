/**
 * Responsive walkthrough + screenshot capture for PACT-022 / Issue #364
 * (Shared status badges and precision-safe money formatting).
 *
 * Usage (from frontend/):
 *   npm run preview &
 *   node scripts/capture-status-and-money.mjs
 *
 * Captures desktop (1280px), mobile (390px), monochrome verification, and
 * loading/empty/error/wallet-disconnected states to docs/design/screenshots/.
 */
import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(HERE, '../../docs/design/screenshots');
const HOST = process.env.STATUS_MONEY_HOST_URL || 'http://localhost:5173';

function findBrowserExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

const CAPTURES = [
  {
    name: 'status-money-desktop.png',
    query: 'view=success&wallet=connected',
    viewport: { width: 1280, height: 900 },
    fullPage: true,
  },
  {
    name: 'status-money-mobile.png',
    query: 'view=success&wallet=connected',
    viewport: { width: 390, height: 844 },
    fullPage: true,
  },
  {
    name: 'status-money-grayscale.png',
    query: 'view=success&wallet=connected&grayscale=1',
    viewport: { width: 1280, height: 900 },
    fullPage: false,
  },
  {
    name: 'status-money-loading.png',
    query: 'view=loading&wallet=connected',
    viewport: { width: 390, height: 844 },
    fullPage: false,
  },
  {
    name: 'status-money-empty.png',
    query: 'view=empty&wallet=connected',
    viewport: { width: 390, height: 844 },
    fullPage: false,
  },
  {
    name: 'status-money-error.png',
    query: 'view=error&wallet=connected',
    viewport: { width: 390, height: 844 },
    fullPage: false,
  },
  {
    name: 'status-money-wallet-disconnected.png',
    query: 'view=success&wallet=disconnected',
    viewport: { width: 390, height: 844 },
    fullPage: false,
  },
];

async function run() {
  await mkdir(OUT_DIR, { recursive: true });
  const executablePath = findBrowserExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  try {
    for (const capture of CAPTURES) {
      const context = await browser.newContext({
        viewport: capture.viewport,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();

      // Prevent external network noise during deterministic capture
      await page.route('**/*', (route) => {
        const url = route.request().url();
        if (url.startsWith(HOST) || url.startsWith('data:') || url.startsWith('blob:')) {
          return route.continue();
        }
        return route.abort();
      });

      const targetUrl = `${HOST}/design/status-and-money?${capture.query}`;
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="status-money-reference"]', { timeout: 15000 });
      await page.waitForFunction(() => {
        const section = document.querySelector('#page-status-money');
        if (!section) return true;
        return Number.parseFloat(getComputedStyle(section).opacity) >= 0.99;
      });

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      if (overflow.scrollWidth > overflow.innerWidth + 1) {
        throw new Error(
          `Horizontal overflow detected in ${capture.name}: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`,
        );
      }

      const outPath = path.join(OUT_DIR, capture.name);
      await page.screenshot({ path: outPath, fullPage: capture.fullPage, animations: 'disabled' });
      console.log(
        `Captured ${capture.name} (${capture.viewport.width}x${capture.viewport.height}, scrollWidth=${overflow.scrollWidth})`,
      );
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
