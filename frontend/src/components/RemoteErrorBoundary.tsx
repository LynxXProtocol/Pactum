import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '../lib/errorReporting';
import {
  classifyAppError,
  toSupportDiagnostic,
  type AppErrorDescriptor,
} from '../features/pacts/appErrors';
import { AppErrorNotice } from '../features/pacts/components/AppErrorNotice';

interface RemoteErrorBoundaryProps {
  /** Human-readable name of the remote module being loaded, shown in the fallback UI. */
  remoteName: string;
  children: ReactNode;
}

interface RemoteErrorBoundaryState {
  descriptor: AppErrorDescriptor | null;
}

/**
 * Catches failures loading or rendering a federated remote module (network failure, the remote's
 * dev server not running, a version mismatch in a shared dependency, ...) so one remote going
 * down degrades gracefully instead of white-screening the whole host application.
 *
 * PACT-111: the fallback says whether the module is unreachable or broke while rendering, gives a
 * support reference, and reports only a redacted diagnostic under that reference.
 */
export class RemoteErrorBoundary extends Component<
  RemoteErrorBoundaryProps,
  RemoteErrorBoundaryState
> {
  state: RemoteErrorBoundaryState = { descriptor: null };

  static getDerivedStateFromError(error: unknown): RemoteErrorBoundaryState {
    return { descriptor: classifyAppError(error, { kind: 'read', operation: 'Load module' }) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const base =
      this.state.descriptor ?? classifyAppError(error, { kind: 'read', operation: 'Load module' });
    const descriptor = { ...base, operation: `Load ${this.props.remoteName} module` };
    reportError(
      new Error(`[${descriptor.supportReference}] remote ${this.props.remoteName} failed`),
      {
        ...toSupportDiagnostic(descriptor, error),
        componentStack: info.componentStack ?? undefined,
      },
    );
  }

  private retry = () => {
    this.setState({ descriptor: null });
  };

  render() {
    const { descriptor } = this.state;
    if (descriptor === null) return this.props.children;
    const unreachable = descriptor.category === 'unavailable';
    return (
      <AppErrorNotice
        descriptor={{
          ...descriptor,
          recovery: 'retry-read',
          title: `${this.props.remoteName} module failed to load`,
          message: unreachable
            ? 'The module could not be downloaded. It may be unavailable or still deploying.'
            : 'The module loaded but stopped with an error. Your agreements are not affected.',
          nextStep: unreachable
            ? 'Check your connection and retry. The rest of Pactum keeps working.'
            : 'Retry. If it fails again, contact support with the reference below.',
        }}
        onRetry={this.retry}
      />
    );
  }
}

export default RemoteErrorBoundary;
