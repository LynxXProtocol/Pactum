import React from 'react';
import { Scale, Lock } from 'lucide-react';

export interface ResolverCaseCardProps {
  pactId: string;
  title: string;
  termsHash: string;
  escrowFormatted: string;
  resolverAddress: string;
  evidenceCount: number;
  onOpenResolverWorkspace?: (pactId: string) => void;
}

export const ResolverCaseCard: React.FC<ResolverCaseCardProps> = ({
  pactId,
  title,
  termsHash,
  escrowFormatted,
  resolverAddress,
  evidenceCount,
  onOpenResolverWorkspace,
}) => {
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-900">
          <Scale className="h-4 w-4 text-amber-600" />
          Disputed Pact #{pactId}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">
          <Lock className="h-3 w-3" />
          {escrowFormatted} Locked
        </span>
      </div>
      <div className="mt-1 font-medium text-slate-900">{title}</div>
      <div className="mt-2 space-y-1 text-xs text-slate-600">
        <div className="truncate font-mono">Resolver: {resolverAddress}</div>
        <div className="truncate font-mono">Terms Hash: {termsHash}</div>
        <div>Evidence Artifacts: {evidenceCount}</div>
      </div>
      {onOpenResolverWorkspace && (
        <button
          type="button"
          onClick={() => onOpenResolverWorkspace(pactId)}
          className="mt-3 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
        >
          Open Resolver Review Workspace
        </button>
      )}
    </div>
  );
};

export default ResolverCaseCard;
