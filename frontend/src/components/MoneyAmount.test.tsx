// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_I128 } from '@pactum/domain';
import { MoneyAmount } from './MoneyAmount';
import { StatusAndMoneyReference } from './StatusAndMoneyReference';

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];

function mount(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  mounted.push({ root, container });
  return container;
}

afterEach(() => {
  while (mounted.length > 0) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.container.remove();
  }
});

describe('<MoneyAmount />', () => {
  it('renders zero, fractional (1 stroop), and large (> MAX_SAFE_INTEGER and i128::MAX) amounts without precision loss', () => {
    const container = mount(
      <div>
        <MoneyAmount amount="0" assetCode="XLM" decimals={7} testId="money-zero" />
        <MoneyAmount amount="1" assetCode="XLM" decimals={7} testId="money-stroop" />
        <MoneyAmount
          amount="90071992547409931"
          assetCode="XLM"
          decimals={7}
          testId="money-large"
        />
        <MoneyAmount
          amount={MAX_I128.toString(10)}
          assetCode="XLM"
          decimals={7}
          testId="money-i128"
        />
      </div>,
    );

    expect(container.querySelector('[data-testid="money-zero"]')!.textContent).toBe('0.00 XLM');
    expect(container.querySelector('[data-testid="money-stroop"]')!.textContent).toBe(
      '0.0000001 XLM',
    );
    expect(container.querySelector('[data-testid="money-large"]')!.textContent).toBe(
      '9,007,199,254.7409931 XLM',
    );
    expect(container.querySelector('[data-testid="money-i128"]')!.textContent).toBe(
      '17,014,118,346,046,923,173,168,730,371,588.4105727 XLM',
    );
  });

  it('communicates credit/debit and semantic meaning via signs and text tags rather than color alone', () => {
    const container = mount(
      <div>
        <MoneyAmount
          amount="250000000"
          assetCode="XLM"
          decimals={7}
          direction="credit"
          semantic="released"
          showSemanticTag
          testId="money-credit"
        />
        <MoneyAmount
          amount="495000000"
          assetCode="USDC"
          decimals={6}
          direction="debit"
          semantic="refunded"
          showSemanticTag
          testId="money-debit"
        />
      </div>,
    );

    const credit = container.querySelector('[data-testid="money-credit"]')!;
    expect(credit.textContent).toContain('+25.00 XLM');
    expect(credit.textContent).toContain('Released');
    expect(credit.getAttribute('aria-label')).toBe('+25.00 XLM, Released');

    const debit = container.querySelector('[data-testid="money-debit"]')!;
    expect(debit.textContent).toContain('−495.00 USDC');
    expect(debit.textContent).toContain('Refunded');
  });

  it('renders explicit loading, empty, and fail-closed invalid states', () => {
    const container = mount(
      <div>
        <MoneyAmount amount="0" loading testId="money-loading" />
        <MoneyAmount amount={null} emptyLabel="No escrow balance" testId="money-empty" />
        <MoneyAmount amount="100.5" assetCode="XLM" decimals={7} testId="money-invalid" />
      </div>,
    );

    const loading = container.querySelector('[data-testid="money-loading"]')!;
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.getAttribute('data-money-state')).toBe('loading');

    const empty = container.querySelector('[data-testid="money-empty"]')!;
    expect(empty.getAttribute('data-money-state')).toBe('empty');
    expect(empty.getAttribute('aria-label')).toBe('No escrow balance');
    expect(empty.textContent).toContain('—');

    const invalid = container.querySelector('[data-testid="money-invalid"]')!;
    expect(invalid.getAttribute('role')).toBe('alert');
    expect(invalid.getAttribute('data-money-state')).toBe('invalid');
    expect(invalid.getAttribute('data-error-code')).toBe('FRACTIONAL_BASE_UNITS');
    expect(invalid.textContent).toContain('Invalid amount');
    expect(invalid.querySelector('svg')?.getAttribute('data-icon-shape')).toBe('alert-triangle');
  });
});

describe('<StatusAndMoneyReference /> interactive states', () => {
  it('switches between success, loading, empty, error (with retry recovery), wallet-disconnected, and monochrome modes', () => {
    const container = mount(<StatusAndMoneyReference />);

    expect(container.querySelector('[data-testid="core-badges-grid"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="money-examples-list"]')).not.toBeNull();

    // Switch to loading state
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="state-btn-loading"]')!.click();
    });
    expect(container.querySelector('[data-testid="view-state-loading"]')).not.toBeNull();

    // Switch to empty state
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="state-btn-empty"]')!.click();
    });
    expect(container.querySelector('[data-testid="view-state-empty"]')).not.toBeNull();

    // Switch to error state and recover via Retry
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="state-btn-error"]')!.click();
    });
    expect(container.querySelector('[data-testid="view-state-error"]')).not.toBeNull();
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="error-retry-btn"]')!.click();
    });
    expect(container.querySelector('[data-testid="core-badges-grid"]')).not.toBeNull();

    // Toggle wallet-disconnected notice
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="toggle-wallet-btn"]')!.click();
    });
    expect(container.querySelector('[data-testid="wallet-disconnected-banner"]')).not.toBeNull();

    // Toggle monochrome check
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="toggle-grayscale-btn"]')!.click();
    });
    const root = container.querySelector('[data-testid="status-money-reference"]')!;
    expect(root.getAttribute('data-grayscale')).toBe('true');

    // Click invalid preset in playground and verify fail-closed diagnostic output
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="preset-invalid"]')!.click();
    });
    expect(container.querySelector('[data-testid="playground-diagnostics"]')!.textContent).toContain(
      'FRACTIONAL_BASE_UNITS',
    );
  });
});
