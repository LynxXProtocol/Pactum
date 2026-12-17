/**
 * Simulated, non-financial agreements for the Payment Pacts demo mode.
 *
 * These fixtures are intentionally local-only:
 * - no wallet addresses
 * - no money amounts, tokens, or payment instructions
 * - no transaction hashes or contract calls
 *
 * Every record carries `simulated: true` and `nonFinancial: true` so the UI and tests can
 * prove the demo never presents itself as a real agreement.
 */

export type DemoRole = 'buyer' | 'seller';

export type DemoAgreementStatus =
  | 'awaiting_seller'
  | 'in_progress'
  | 'delivered'
  | 'completed'
  | 'disputed';

export interface DemoAgreement {
  id: string;
  title: string;
  deliverable: string;
  buyerName: string;
  sellerName: string;
  dueLabel: string;
  terms: string[];
  status: DemoAgreementStatus;
  simulated: true;
  nonFinancial: true;
}

export const DEMO_AGREEMENTS: readonly DemoAgreement[] = [
  {
    id: 'demo-copy-handoff',
    title: 'Website copy handoff',
    deliverable: 'Three draft pages for a community garden website',
    buyerName: 'Maya (buyer)',
    sellerName: 'Jordan (seller)',
    dueLabel: 'Due in 4 days (simulated)',
    terms: [
      'Deliver three plain-language draft pages.',
      'Share one revision round after buyer notes.',
      'No money changes hands in this demo.',
    ],
    status: 'awaiting_seller',
    simulated: true,
    nonFinancial: true,
  },
  {
    id: 'demo-logo-files',
    title: 'Logo file delivery',
    deliverable: 'Editable logo files and a one-page usage note',
    buyerName: 'Maya (buyer)',
    sellerName: 'Sam (seller)',
    dueLabel: 'Due in 2 days (simulated)',
    terms: [
      'Deliver editable source files and a short usage note.',
      'Buyer confirms the files are readable and complete.',
      'No money changes hands in this demo.',
    ],
    status: 'in_progress',
    simulated: true,
    nonFinancial: true,
  },
  {
    id: 'demo-workshop-notes',
    title: 'Workshop notes handoff',
    deliverable: 'Plain-language notes from a 60-minute planning session',
    buyerName: 'Maya (buyer)',
    sellerName: 'Jordan (seller)',
    dueLabel: 'Delivered yesterday (simulated)',
    terms: [
      'Deliver notes within one day of the session.',
      'Buyer accepts the notes or opens a simulated concern.',
      'No money changes hands in this demo.',
    ],
    status: 'delivered',
    simulated: true,
    nonFinancial: true,
  },
];

export function cloneDemoAgreements(): DemoAgreement[] {
  return DEMO_AGREEMENTS.map((agreement) => ({
    ...agreement,
    terms: [...agreement.terms],
  }));
}
