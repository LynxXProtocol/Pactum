import { useState, useSyncExternalStore } from 'react';
import type { TransactionLookup } from '../moneyAction';
import {
  hasMoneyActionOwner,
  orphanedMoneyActionScopes,
  subscribeMoneyActions,
} from '../moneyActionStore';
import { useMoneyAction } from '../useMoneyAction';
import { MoneyActionNotice } from './MoneyActionNotice';

export interface UnsettledMoneyActionsProps {
  lookupTransaction?: (hash: string) => Promise<TransactionLookup>;
}

/**
 * Shows money actions whose outcome is unknown but whose own panel is not on
 * screen, for example a dispute raised before navigating Home and back. They
 * still lock every money action, so the user must be able to see why and
 * check their status from here (PACT-111).
 */
export function UnsettledMoneyActions({ lookupTransaction }: UnsettledMoneyActionsProps) {
  const orphaned = useSyncExternalStore(
    subscribeMoneyActions,
    orphanedMoneyActionScopes,
    orphanedMoneyActionScopes,
  );
  // Keep showing a scope after its check settles it, so the user sees the
  // result ("Confirmed" or "You can try again") until they dismiss it.
  const [shown, setShown] = useState<string[]>([]);
  const added = orphaned.filter((scope) => !shown.includes(scope));
  if (added.length > 0) setShown([...shown, ...added]);

  const visible = [...shown, ...added].filter((scope) => !hasMoneyActionOwner(scope));
  if (visible.length === 0) return null;
  return (
    <div style={{ marginBottom: '14px' }}>
      {visible.map((scope) => (
        <OrphanedMoneyAction key={scope} scope={scope} lookupTransaction={lookupTransaction} />
      ))}
    </div>
  );
}

function OrphanedMoneyAction({
  scope,
  lookupTransaction,
}: {
  scope: string;
  lookupTransaction?: (hash: string) => Promise<TransactionLookup>;
}) {
  const action = useMoneyAction({ operation: '', scope, owner: false, lookupTransaction });
  const { phase } = action.state;
  if (phase === 'idle' || phase === 'submitting') return null;
  return (
    <div>
      {(phase === 'uncertain' || phase === 'reconciling') && (
        <p style={{ margin: '0 0 6px', fontSize: '13px' }}>
          An earlier <strong>{action.state.descriptor.operation}</strong> is not settled yet. Every
          money action stays locked until it is.
        </p>
      )}
      <MoneyActionNotice action={action} />
    </div>
  );
}
