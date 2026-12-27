import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '../../../lib/errorReporting';
import { classifyAppError, toSupportDiagnostic, type AppErrorDescriptor } from '../appErrors';
import { AppErrorNotice } from './AppErrorNotice';

export interface FeatureErrorBoundaryProps {
  /** Non-private name of the feature, e.g. "Proof of delivery". */
  feature: string;
  children: ReactNode;
  /** A change in any key clears the failure, e.g. the selected pact id. */
  resetKeys?: readonly unknown[];
}

interface FeatureErrorBoundaryState {
  descriptor: AppErrorDescriptor | null;
}

/**
 * Contains a crash inside one feature (PACT-111), so the rest of the app, and
 * the user's active agreements, keep working. The fallback names the feature,
 * gives a support reference, and offers to reload just that feature. Only the
 * redacted diagnostic goes to the error reporters, never the raw error text.
 */
export class FeatureErrorBoundary extends Component<
  FeatureErrorBoundaryProps,
  FeatureErrorBoundaryState
> {
  state: FeatureErrorBoundaryState = { descriptor: null };

  static getDerivedStateFromError(error: unknown): FeatureErrorBoundaryState {
    // Switch to the fallback in this render; the feature name is added when reporting.
    return { descriptor: classifyAppError(error, { kind: 'read', operation: 'Render feature' }) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const base =
      this.state.descriptor ??
      classifyAppError(error, { kind: 'read', operation: 'Render feature' });
    const descriptor = { ...base, operation: `Render ${this.props.feature}` };
    reportError(
      new Error(`[${descriptor.supportReference}] ${this.props.feature} failed to render`),
      {
        ...toSupportDiagnostic(descriptor, error),
        componentStack: info.componentStack ?? undefined,
      },
    );
  }

  componentDidUpdate(previous: FeatureErrorBoundaryProps): void {
    if (this.state.descriptor === null) return;
    const before = previous.resetKeys ?? [];
    const after = this.props.resetKeys ?? [];
    if (before.length !== after.length || after.some((key, i) => !Object.is(key, before[i]))) {
      this.reset();
    }
  }

  private reset = () => {
    this.setState({ descriptor: null });
  };

  render() {
    const { descriptor } = this.state;
    if (descriptor === null) return this.props.children;
    return (
      <section aria-label={`${this.props.feature} unavailable`}>
        <AppErrorNotice
          descriptor={{
            ...descriptor,
            recovery: 'retry-read',
            title: `${this.props.feature} stopped working`,
            message:
              'This part of Pactum hit an error. Your agreements and the rest of the app are not affected.',
            nextStep:
              'Reload this section. If it fails again, contact support with the reference below.',
          }}
          onRetry={this.reset}
        />
      </section>
    );
  }
}

export default FeatureErrorBoundary;
