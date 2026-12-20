// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addErrorReporter, type ErrorDetails } from '../../../lib/errorReporting';
import { RemoteErrorBoundary } from '../../../components/RemoteErrorBoundary';
import { FeatureErrorBoundary } from './FeatureErrorBoundary';

const PRIVATE = 'escrow terms: 900 XLM to project falcon';
let shouldThrow = true;
const unsubscribers: Array<() => void> = [];

function Fragile() {
  if (shouldThrow) throw new Error(PRIVATE);
  return <p>Feature ready</p>;
}

function ActiveAgreements() {
  const [count] = useState(3);
  return <p>{count} active agreements</p>;
}

afterEach(() => {
  cleanup();
  while (unsubscribers.length > 0) unsubscribers.pop()?.();
  shouldThrow = true;
  vi.restoreAllMocks();
});

function captureReports(): ErrorDetails[] {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const reports: ErrorDetails[] = [];
  unsubscribers.push(addErrorReporter((details) => reports.push(details)));
  return reports;
}

describe('FeatureErrorBoundary', () => {
  it('contains a crashing feature and keeps the rest of the page working', () => {
    captureReports();
    render(
      <>
        <ActiveAgreements />
        <FeatureErrorBoundary feature="Proof of delivery">
          <Fragile />
        </FeatureErrorBoundary>
      </>,
    );
    expect(screen.getByText('3 active agreements')).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Proof of delivery stopped working');
    expect(alert.textContent).toMatch(/Support reference: PCT-[0-9A-Z]{4}-[0-9A-Z]{4}/);
  });

  it('reports the reference with a redacted diagnostic, never the raw error text', () => {
    const reports = captureReports();
    render(
      <FeatureErrorBoundary feature="Seller profile">
        <Fragile />
      </FeatureErrorBoundary>,
    );
    const reference = /PCT-[0-9A-Z]{4}-[0-9A-Z]{4}/.exec(
      screen.getByRole('alert').textContent ?? '',
    )?.[0];
    const report = reports.find((r) => r.error.message.includes('Seller profile failed to render'));
    expect(report?.error.message).toContain(reference);
    expect(report?.errorInfo).toMatchObject({
      supportReference: reference,
      operation: 'Render Seller profile',
    });
    expect(report?.error.message).not.toContain('falcon');
    expect(document.body.textContent).not.toContain('falcon');
  });

  it('reloads only the feature when the user tries again', () => {
    captureReports();
    render(
      <FeatureErrorBoundary feature="Proof of delivery">
        <Fragile />
      </FeatureErrorBoundary>,
    );
    shouldThrow = false;
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(screen.getByText('Feature ready')).toBeTruthy();
  });

  it('clears the failure when a reset key changes', () => {
    captureReports();
    const { rerender } = render(
      <FeatureErrorBoundary feature="Proof of delivery" resetKeys={['1']}>
        <Fragile />
      </FeatureErrorBoundary>,
    );
    shouldThrow = false;
    rerender(
      <FeatureErrorBoundary feature="Proof of delivery" resetKeys={['2']}>
        <Fragile />
      </FeatureErrorBoundary>,
    );
    expect(screen.getByText('Feature ready')).toBeTruthy();
  });
});

describe('RemoteErrorBoundary', () => {
  function Unreachable(): never {
    throw new TypeError('Failed to fetch dynamically imported module: http://x/remoteEntry.js');
  }

  it('names an unreachable remote and gives a support reference', () => {
    captureReports();
    render(
      <RemoteErrorBoundary remoteName="wizard">
        <Unreachable />
      </RemoteErrorBoundary>,
    );
    const alert = screen.getByRole('alert');
    expect(alert.dataset.category).toBe('unavailable');
    expect(alert.textContent).toContain('wizard module failed to load');
    expect(alert.textContent).toContain('could not be downloaded');
    expect(alert.textContent).toMatch(/PCT-[0-9A-Z]{4}-[0-9A-Z]{4}/);
  });

  it('separates a remote that crashed while rendering, and hides its error text', () => {
    captureReports();
    render(
      <RemoteErrorBoundary remoteName="dashboard">
        <Fragile />
      </RemoteErrorBoundary>,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('stopped with an error');
    expect(alert.textContent).not.toContain('falcon');
  });
});
