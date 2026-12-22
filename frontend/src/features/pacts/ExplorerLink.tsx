import type { ReactNode } from 'react';
import { buildExplorerLink, type ExplorerTarget } from './explorerLinks';

export interface ExplorerLinkProps {
  network: string | null | undefined;
  target: ExplorerTarget;
  id: string | null | undefined;
  /** Visible content for a generated link; defaults to the validated identifier. */
  children?: ReactNode;
  className?: string;
}

/**
 * Renders a trusted explorer link, or an explicit pending/unknown status with
 * no anchor when a safe link cannot be produced.
 */
export default function ExplorerLink({ network, target, id, children, className }: ExplorerLinkProps) {
  const result = buildExplorerLink({ network, target, id });
  if (result.state === 'ready') {
    return (
      <a href={result.url} target="_blank" rel="noopener noreferrer" className={className}>
        {children ?? result.id}
      </a>
    );
  }
  return (
    <span
      className={className ? `explorer-link-state ${className}` : 'explorer-link-state'}
      data-explorer-state={result.state}
      role="status"
    >
      {children ?? (result.state === 'pending' ? 'Pending' : (id ?? 'Unavailable'))}
      {' — '}
      {result.message}
    </span>
  );
}
