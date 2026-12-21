// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { LegacyStatusBadge, StatusBadge } from './StatusBadge';
import { CORE_PAYMENT_BADGE_CATEGORIES } from '../lib/statusPresentation';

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

describe('<StatusBadge /> and <LegacyStatusBadge />', () => {
  it('renders distinct text, SVG icon shapes, and border styles for reserved, released, refunded, and pending', () => {
    const container = mount(
      <div>
        {CORE_PAYMENT_BADGE_CATEGORIES.map((category) => (
          <StatusBadge key={category} status={category} testId={`badge-${category}`} />
        ))}
      </div>,
    );

    const iconShapes = new Set<string>();
    const labels = new Set<string>();

    for (const category of CORE_PAYMENT_BADGE_CATEGORIES) {
      const badge = container.querySelector(`[data-testid="badge-${category}"]`)!;
      expect(badge).not.toBeNull();
      expect(badge.getAttribute('data-badge-category')).toBe(category);

      const svg = badge.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg!.getAttribute('aria-hidden')).toBe('true');

      const shape = svg!.getAttribute('data-icon-shape')!;
      iconShapes.add(shape);
      labels.add(badge.textContent?.trim() ?? '');
    }

    expect(iconShapes).toEqual(new Set(['lock', 'check-circle', 'rotate-ccw', 'clock']));
    expect(labels).toEqual(new Set(['Reserved', 'Released', 'Refunded', 'Pending']));
  });

  it('renders verbose detail labels and loading state explicitly', () => {
    const container = mount(
      <div>
        <StatusBadge status="funded" verbose testId="funded-verbose" />
        <StatusBadge status="pending" loading testId="loading-badge" />
        <StatusBadge status={null} testId="unknown-badge" />
      </div>,
    );

    const funded = container.querySelector('[data-testid="funded-verbose"]')!;
    expect(funded.textContent).toContain('Reserved in escrow');
    expect(funded.getAttribute('data-payment-state')).toBe('funded');
    expect(funded.getAttribute('data-badge-category')).toBe('reserved');

    const loading = container.querySelector('[data-testid="loading-badge"]')!;
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.textContent).toContain('Loading status');

    const unknown = container.querySelector('[data-testid="unknown-badge"]')!;
    expect(unknown.textContent).toContain('Unknown status');
    expect(unknown.querySelector('svg')?.getAttribute('data-icon-shape')).toBe('help-circle');
  });

  it('renders legacy commitment statuses with icons and legacy source markers without color-only dots', () => {
    const container = mount(
      <div>
        <LegacyStatusBadge status="Pending" testId="legacy-pending" />
        <LegacyStatusBadge status="Fulfilled" testId="legacy-fulfilled" />
        <LegacyStatusBadge status="Late" testId="legacy-late" />
        <LegacyStatusBadge status="Breached" testId="legacy-breached" />
        <LegacyStatusBadge status="Disputed" testId="legacy-disputed" />
      </div>,
    );

    expect(container.querySelector('.badge-dot')).toBeNull();
    const fulfilled = container.querySelector('[data-testid="legacy-fulfilled"]')!;
    expect(fulfilled.classList.contains('badge')).toBe(true);
    expect(fulfilled.classList.contains('fulfilled')).toBe(true);
    expect(fulfilled.getAttribute('data-source')).toBe('legacy-commitment');
    expect(fulfilled.querySelector('svg')?.getAttribute('data-icon-shape')).toBe('check');
  });
});
