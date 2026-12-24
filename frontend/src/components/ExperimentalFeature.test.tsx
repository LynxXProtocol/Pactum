import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  ExperimentalDisabledNotice,
  ExperimentalFeatureErrorNotice,
  ExperimentalFeatureGate,
} from './ExperimentalFeature';

/**
 * Focused component coverage for the experimental entrypoint states
 * (Issue #401). The test build sets no NEXT_PUBLIC_EXPERIMENTAL_* vars, so these
 * exercise the production-default disabled state: explicit, accessible,
 * diagnosable, and rendered without touching the feature itself (no wallet
 * connection required, plain wrapping text for narrow layouts).
 */
describe('ExperimentalDisabledNotice', () => {
  it.each([
    ['mesh', 'NEXT_PUBLIC_EXPERIMENTAL_MESH=true'],
    ['rollup', 'NEXT_PUBLIC_EXPERIMENTAL_ROLLUP=true'],
    ['crdtBridge', 'NEXT_PUBLIC_EXPERIMENTAL_CRDT_BRIDGE=true'],
  ] as const)('renders an accessible disabled state for %s', (feature, switchHint) => {
    const html = renderToStaticMarkup(<ExperimentalDisabledNotice feature={feature} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain(`data-experimental-feature="${feature}"`);
    expect(html).toContain('data-state="disabled"');
    expect(html).toContain('disabled');
    expect(html).toContain(switchHint);
    expect(html).toContain('unaffected');
  });
});

describe('ExperimentalFeatureGate (production defaults)', () => {
  it('renders the disabled notice and never renders the feature children', () => {
    let childRendered = false;
    function FeatureChild() {
      childRendered = true;
      return <div>feature-child-marker</div>;
    }
    const html = renderToStaticMarkup(
      <ExperimentalFeatureGate feature="mesh" loadingLabel="BFT Mesh Network">
        <FeatureChild />
      </ExperimentalFeatureGate>,
    );
    expect(childRendered).toBe(false);
    expect(html).toContain('data-state="disabled"');
    expect(html).not.toContain('feature-child-marker');
  });
});

describe('ExperimentalFeatureErrorNotice (failed lazy chunk)', () => {
  it('shows a contained alert telling the user to reload, not an in-place retry', () => {
    const html = renderToStaticMarkup(
      <ExperimentalFeatureErrorNotice
        feature="crdtBridge"
        loadingLabel="CRDT sync bridge"
        error={new Error('Failed to fetch dynamically imported module')}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-experimental-feature="crdtBridge"');
    expect(html).toContain('data-state="error"');
    expect(html).toContain('CRDT sync bridge failed to load');
    expect(html).toContain('unaffected');
    expect(html).toContain('Reload the page');
    expect(html).toContain('Reload page');
    expect(html).not.toContain('>Retry<');
  });

  it('wires the recovery button to a real reload, since a rejected lazy import is cached', () => {
    const onReload = vi.fn();
    const notice = ExperimentalFeatureErrorNotice({
      feature: 'mesh',
      loadingLabel: 'BFT Mesh Network',
      error: new Error('chunk load failed'),
      onReload,
    }) as ReactElement<{ children?: ReactNode }>;

    // No DOM test environment in this repo: walk the element tree to the
    // button and invoke its click handler directly.
    const findButton = (node: ReactNode): ReactElement<{ onClick?: () => void }> | null => {
      if (node === null || typeof node !== 'object') return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = findButton(child);
          if (found) return found;
        }
        return null;
      }
      const element = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>;
      if (element.type === 'button') return element;
      return findButton(element.props.children);
    };

    const button = findButton(notice);
    expect(button).not.toBeNull();
    button?.props.onClick?.();
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});
