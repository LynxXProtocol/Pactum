import type { Page } from '@playwright/test';

/** Mock the backend challenge exchange while exercising the wallet signing UI. */
export async function signInForCommitments(page: Page) {
  await page.route('**/auth/challenge', (route) =>
    route.fulfill({ json: { challengeId: 'test-challenge', message: 'Test wallet sign-in' } }),
  );
  await page.route('**/auth/verify', (route) =>
    route.fulfill({ json: { token: 'test-session', subject: { linkedAddresses: [] } } }),
  );
  await page.getByRole('button', { name: 'Sign in to view commitments' }).click();
}
