// @vitest-environment jsdom
import * as matchers from '@testing-library/jest-dom/matchers';
import type {} from '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { TransactionReviewPage } from './TransactionReviewPage';
import {
  TRANSACTION_WARNING_FIXTURES,
  findFixtureWarning,
  type TransactionWarningFixture,
} from './fixtures';
import {
  TRANSACTION_WARNING_IDS,
  TRANSACTION_WARNING_MODEL_VERSION,
  UNCERTAINTY_LANGUAGE,
  type TransactionWarningReport,
  type WarningSeverity,
} from '../../lib/wallet-adapters/transaction-warnings';
import { RECOGNIZED_ASSET_SOURCE_VERSION } from '../../lib/wallet-adapters/recognized-assets';

expect.extend(matchers);

afterEach(() => {
  cleanup();
});

const SEVERITY_LABELS: Readonly<Record<WarningSeverity, string>> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Information',
};

const AFFIRMATIVE_SAFETY_OR_ADVICE =
  /\b(?:is|are|was|were)\s+(?:safe|legitimate|trusted|guaranteed)\b|\bguaranteed\b|\blegitimate\b|\btrusted\b|\bverified as\b|\brisk[- ]free\b|\bwe recommend\b|\byou should (?:buy|sell|invest|send|sign)\b|\bsafe to sign\b/i;

function renderFixture(fixture: TransactionWarningFixture) {
  return render(
    <TransactionReviewPage
      report={fixture.report}
      summary="Fixture review summary"
      networkPassphrase="Test SDF Network ; September 2015"
    />,
  );
}

describe('TransactionReviewPage warning fixtures (issue #349)', () => {
  it('has at least one fixture for every stable warning identifier', () => {
    const covered = new Set(TRANSACTION_WARNING_FIXTURES.map((fixture) => fixture.warningId));
    const missing = TRANSACTION_WARNING_IDS.filter((id) => !covered.has(id));
    expect(missing).toEqual([]);
    expect(TRANSACTION_WARNING_FIXTURES.length).toBeGreaterThanOrEqual(
      TRANSACTION_WARNING_IDS.length,
    );
  });

  it('covers both known-requirement outcomes and an unverified requirement', () => {
    const memoFixtureNames = TRANSACTION_WARNING_FIXTURES.filter(
      (fixture) => fixture.warningId === 'memo-requirement-known',
    ).map((fixture) => fixture.name);
    expect(memoFixtureNames).toEqual([
      'memo-requirement-known-missing',
      'memo-requirement-known-present',
    ]);
    expect(
      TRANSACTION_WARNING_FIXTURES.some(
        (fixture) => fixture.warningId === 'memo-requirement-unverified',
      ),
    ).toBe(true);
  });

  for (const fixture of TRANSACTION_WARNING_FIXTURES) {
    it(`renders ${fixture.name} with a stable id, severity, headline, explanation, and source of truth`, () => {
      const warning = findFixtureWarning(fixture);
      expect(warning).toBeDefined();
      expect(warning).toMatchObject({
        id: fixture.warningId,
        severity: fixture.expected.severity,
        headline: fixture.expected.headline,
        sourceOfTruth: fixture.expected.sourceOfTruth,
      });
      expect(warning?.explanation.length).toBeGreaterThan(40);

      renderFixture(fixture);

      const card = screen.getByTestId(`warning-${fixture.warningId}`);
      expect(card).toHaveAttribute('data-warning-id', fixture.warningId);
      expect(card).toHaveAttribute('data-severity', fixture.expected.severity);
      expect(
        within(card).getByText(SEVERITY_LABELS[fixture.expected.severity]),
      ).toBeInTheDocument();
      expect(within(card).getByText(fixture.expected.headline)).toBeInTheDocument();
      expect(card).toHaveTextContent(warning?.explanation ?? '');
      for (const fragment of fixture.expected.explanationIncludes) {
        expect(card.textContent).toContain(fragment);
      }
      expect(within(card).getByText(fixture.expected.sourceOfTruth)).toBeInTheDocument();

      if (fixture.expected.assetId) {
        expect(card).toHaveTextContent(`Asset: ${fixture.expected.assetId}`);
      }
      if (fixture.expected.operationIndex !== undefined) {
        expect(card).toHaveTextContent(`Operation #${fixture.expected.operationIndex}`);
      }

      // The review page is presentational: it never offers signing or submission controls.
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.getByTestId('review-disclaimer')).toHaveTextContent('not financial advice');
      expect(screen.getByTestId('review-disclaimer')).toHaveTextContent(
        'do not guarantee safety or legitimacy',
      );
      expect(screen.getByTestId('review-disclaimer')).toHaveTextContent(
        'does not block, sign, or submit transactions',
      );
    });
  }

  it('uses the approved uncertainty language for unknown issuers and unknown assets', () => {
    const cases: Array<{ name: string; headline: string }> = [
      { name: 'unknown-issuer', headline: UNCERTAINTY_LANGUAGE.issuerNotRecognized },
      { name: 'unknown-asset', headline: UNCERTAINTY_LANGUAGE.assetNotRecognized },
    ];

    for (const testCase of cases) {
      const fixture = TRANSACTION_WARNING_FIXTURES.find((item) => item.name === testCase.name);
      expect(fixture).toBeDefined();
      renderFixture(fixture as TransactionWarningFixture);
      const card = screen.getByTestId(`warning-${fixture?.warningId}`);
      expect(within(card).getByText(testCase.headline)).toBeInTheDocument();
      expect(card).toHaveTextContent(UNCERTAINTY_LANGUAGE.noSafetyGuarantee);
      expect(card.textContent).not.toMatch(AFFIRMATIVE_SAFETY_OR_ADVICE);
      cleanup();
    }
  });

  it('renders a recognized issuer without labelling the asset safe', () => {
    const fixture = TRANSACTION_WARNING_FIXTURES.find(
      (item) => item.warningId === 'recognized-issuer',
    ) as TransactionWarningFixture;
    renderFixture(fixture);
    const card = screen.getByTestId('warning-recognized-issuer');
    expect(within(card).getByText(UNCERTAINTY_LANGUAGE.issuerRecognized)).toBeInTheDocument();
    expect(card).toHaveTextContent('not an endorsement');
    expect(card).toHaveTextContent(UNCERTAINTY_LANGUAGE.noSafetyGuarantee);
    expect(card.textContent).not.toMatch(AFFIRMATIVE_SAFETY_OR_ADVICE);
  });

  it('never phrases rendered warning text as a safety guarantee or financial advice', () => {
    for (const fixture of TRANSACTION_WARNING_FIXTURES) {
      renderFixture(fixture);
      const warning = findFixtureWarning(fixture);
      const card = screen.getByTestId(`warning-${fixture.warningId}`);
      const renderedText = `${warning?.headline ?? ''} ${warning?.explanation ?? ''}`;
      expect(renderedText).not.toMatch(AFFIRMATIVE_SAFETY_OR_ADVICE);
      expect(card.textContent ?? '').not.toMatch(AFFIRMATIVE_SAFETY_OR_ADVICE);
      cleanup();
    }
  });

  it('renders multiple warnings in severity order with a matching count', () => {
    const fixture = TRANSACTION_WARNING_FIXTURES.find(
      (item) => item.warningId === 'network-mismatch',
    ) as TransactionWarningFixture;
    expect(fixture.report.warnings.length).toBeGreaterThan(1);

    const { container } = renderFixture(fixture);
    const section = screen.getByLabelText('Transaction review');
    expect(section).toHaveAttribute('data-warning-count', String(fixture.report.warnings.length));

    const cards = Array.from(container.querySelectorAll('[data-warning-id]'));
    expect(cards).toHaveLength(fixture.report.warnings.length);
    expect(cards.map((card) => card.getAttribute('data-severity'))).toEqual(
      fixture.report.warnings.map((warning) => warning.severity),
    );
    expect(cards[0]).toHaveAttribute('data-severity', 'critical');
  });

  it('renders an explicit no-warning state that is still not a safety guarantee', () => {
    const emptyReport: TransactionWarningReport = {
      version: TRANSACTION_WARNING_MODEL_VERSION,
      warnings: [],
      highestSeverity: null,
      counts: { critical: 0, warning: 0, info: 0 },
      recognizedAssetSourceVersion: RECOGNIZED_ASSET_SOURCE_VERSION,
    };

    render(
      <TransactionReviewPage
        report={emptyReport}
        summary="A transaction with no emitted warnings"
        networkPassphrase="Test SDF Network ; September 2015"
      />,
    );

    expect(screen.getByLabelText('Transaction review')).toHaveAttribute('data-warning-count', '0');
    expect(screen.getByTestId('review-no-warnings')).toHaveTextContent(
      'No review warnings were produced for this transaction',
    );
    expect(screen.getByTestId('review-no-warnings')).toHaveTextContent(
      'not a safety or legitimacy guarantee',
    );
    expect(screen.getByTestId('review-disclaimer')).toBeInTheDocument();
    expect(screen.getByText('A transaction with no emitted warnings')).toBeInTheDocument();
    expect(screen.getByText(/Network: Test SDF Network/)).toBeInTheDocument();
  });
});
