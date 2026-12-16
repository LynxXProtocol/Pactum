import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ExperimentalDisabledNotice, ExperimentalFeatureGate } from './ExperimentalFeature';

/**
 * Focused component coverage for the experimental entrypoint states
 * (Issue #401). The test build sets no VITE_EXPERIMENTAL_* vars, so these
 * exercise the production-default disabled state: explicit, accessible,
 * diagnosable, and rendered without touching the feature itself (no wallet
 * connection required, plain wrapping text for narrow layouts).
 */
describe('ExperimentalDisabledNotice', () => {
  it.each([
    ['mesh', 'VITE_EXPERIMENTAL_MESH=true'],
    ['rollup', 'VITE_EXPERIMENTAL_ROLLUP=true'],
    ['crdtBridge', 'VITE_EXPERIMENTAL_CRDT_BRIDGE=true'],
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
