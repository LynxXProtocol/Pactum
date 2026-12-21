/**
 * One store for every money action in the app (PACT-111 / #453).
 *
 * A money action whose outcome is unknown must block every other money
 * action, wherever it was started, until it is settled. Its state therefore
 * cannot live in the component that started it: that component may unmount
 * (navigating Home, switching tabs) while the transaction can still land.
 *
 * Each action keeps its state under a scope key, such as
 * `pact:42:resolve`. Components that use the same scope share one state, and
 * a remounted component finds it again. Unsettled outcomes are also kept in
 * `sessionStorage`, so a reload of the same tab does not unlock them.
 *
 * The lock is deliberately global rather than per wallet or per agreement:
 * an unknown outcome from one wallet still blocks the others. That can only
 * ask for a status check that was not strictly needed, never allow a second
 * payment.
 */
import type { AppErrorDescriptor } from './appErrors';
import {
  moneyActionReducer,
  type MoneyActionEvent,
  type MoneyActionState,
  type ReconcileOutcome,
} from './moneyAction';

export type StoredMoneyActionState = MoneyActionState<AppErrorDescriptor>;

interface Entry {
  state: StoredMoneyActionState;
  /** Caller data kept with the action, such as the allocation it submitted. */
  context: unknown;
}

interface PersistedEntry {
  scope: string;
  descriptor: AppErrorDescriptor;
  lastCheck: ReconcileOutcome['status'] | null;
  context: unknown;
}

const STORAGE_KEY = 'pactum.unsettledMoneyActions.v1';
const IDLE: StoredMoneyActionState = { phase: 'idle' };

const entries = new Map<string, Entry>();
const owners = new Map<string, number>();
const listeners = new Set<() => void>();
let unsettledSnapshot: string[] = [];

function isUnsettled(state: StoredMoneyActionState): boolean {
  return (
    state.phase === 'submitting' || state.phase === 'uncertain' || state.phase === 'reconciling'
  );
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function persist(): void {
  const store = storage();
  if (!store) return;
  const saved: PersistedEntry[] = [];
  for (const [scope, { state, context }] of entries) {
    if (state.phase === 'uncertain' || state.phase === 'reconciling') {
      saved.push({
        scope,
        descriptor: state.descriptor,
        lastCheck: state.phase === 'uncertain' ? state.lastCheck : null,
        context,
      });
    }
  }
  try {
    if (saved.length > 0) store.setItem(STORAGE_KEY, JSON.stringify(saved));
    else store.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or disabled: the in-memory lock still holds for this page.
  }
}

function isDescriptor(value: unknown): value is AppErrorDescriptor {
  const d = value as Partial<AppErrorDescriptor> | null;
  return (
    typeof d === 'object' &&
    d !== null &&
    d.kind === 'money-action' &&
    typeof d.supportReference === 'string' &&
    typeof d.title === 'string' &&
    typeof d.message === 'string' &&
    typeof d.nextStep === 'string' &&
    typeof d.operation === 'string'
  );
}

function restore(): void {
  const raw = storage()?.getItem(STORAGE_KEY);
  if (!raw) return;
  try {
    const saved = JSON.parse(raw) as unknown;
    if (!Array.isArray(saved)) return;
    for (const item of saved as Partial<PersistedEntry>[]) {
      if (typeof item?.scope !== 'string' || !isDescriptor(item.descriptor)) continue;
      entries.set(item.scope, {
        // A check that was running when the page went away is simply not done.
        state: {
          phase: 'uncertain',
          descriptor: item.descriptor,
          lastCheck: item.lastCheck ?? null,
        },
        context: item.context ?? null,
      });
    }
  } catch {
    // Unreadable data: start without it rather than fail to load the app.
  }
  refreshSnapshot();
}

function refreshSnapshot(): void {
  const next = [...entries]
    .filter(([, entry]) => entry.state.phase === 'uncertain' || entry.state.phase === 'reconciling')
    .map(([scope]) => scope);
  if (next.join('\n') !== unsettledSnapshot.join('\n')) unsettledSnapshot = next;
}

function changed(): void {
  refreshSnapshot();
  persist();
  for (const listener of listeners) listener();
}

restore();

export function subscribeMoneyActions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getMoneyActionState(scope: string): StoredMoneyActionState {
  return entries.get(scope)?.state ?? IDLE;
}

export function getMoneyActionContext(scope: string): unknown {
  return entries.get(scope)?.context ?? null;
}

/**
 * Applies `event` to the action under `scope`. `context` replaces the stored
 * caller data when given. Returns the new state.
 */
export function dispatchMoneyAction(
  scope: string,
  event: MoneyActionEvent<AppErrorDescriptor>,
  context?: unknown,
): StoredMoneyActionState {
  const entry = entries.get(scope) ?? { state: IDLE, context: null };
  const state = moneyActionReducer(entry.state, event);
  const nextContext = context === undefined ? entry.context : context;
  if (state === entry.state && nextContext === entry.context) return state;
  entries.set(scope, { state, context: nextContext });
  changed();
  return state;
}

/** True while any money action is in flight or has an unknown outcome. */
export function anyMoneyActionUnsettled(): boolean {
  for (const { state } of entries.values()) if (isUnsettled(state)) return true;
  return false;
}

/** Scopes whose outcome is unknown. A stable array between changes. */
export function unsettledMoneyActionScopes(): string[] {
  return unsettledSnapshot;
}

/**
 * Records that a component showing `scope` is mounted. The returned function
 * undoes it, and forgets a settled action nobody shows any more.
 */
export function registerMoneyActionOwner(scope: string): () => void {
  owners.set(scope, (owners.get(scope) ?? 0) + 1);
  for (const listener of listeners) listener();
  return () => {
    const count = (owners.get(scope) ?? 1) - 1;
    if (count > 0) {
      owners.set(scope, count);
    } else {
      owners.delete(scope);
      const entry = entries.get(scope);
      if (entry && !isUnsettled(entry.state)) entries.delete(scope);
    }
    for (const listener of listeners) listener();
  };
}

/** True when a mounted component shows `scope`. */
export function hasMoneyActionOwner(scope: string): boolean {
  return (owners.get(scope) ?? 0) > 0;
}

let orphanedSnapshot: string[] = [];

/**
 * Scopes with an unknown outcome that no mounted component shows, for
 * example a dispute started in a panel the user has navigated away from.
 * A stable array between changes.
 */
export function orphanedMoneyActionScopes(): string[] {
  const next = unsettledSnapshot.filter((scope) => !hasMoneyActionOwner(scope));
  if (next.join('\n') !== orphanedSnapshot.join('\n')) orphanedSnapshot = next;
  return orphanedSnapshot;
}

/** Clears every action and the saved copy. For tests. */
export function resetMoneyActionStore(): void {
  entries.clear();
  owners.clear();
  storage()?.removeItem(STORAGE_KEY);
  changed();
}

/** Re-reads the saved copy, as a fresh page load would. For tests. */
export function reloadMoneyActionStore(): void {
  entries.clear();
  owners.clear();
  restore();
  for (const listener of listeners) listener();
}
