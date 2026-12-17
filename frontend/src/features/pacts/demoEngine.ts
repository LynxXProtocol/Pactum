import {
  cloneDemoAgreements,
  type DemoAgreement,
  type DemoAgreementStatus,
  type DemoRole,
} from './demoAgreements';

export type { DemoAgreement, DemoAgreementStatus, DemoRole } from './demoAgreements';

export type DemoActionId =
  | 'start_work'
  | 'mark_delivered'
  | 'accept_delivery'
  | 'open_concern'
  | 'respond_to_concern'
  | 'accept_resolution';

export interface DemoAction {
  id: DemoActionId;
  label: string;
  description: string;
  nextStatus: DemoAgreementStatus;
}

export interface DemoStatusMeta {
  status: DemoAgreementStatus;
  label: string;
  /** Text glyph shown next to the label so status is never communicated by colour alone. */
  icon: string;
  description: string;
  tone: 'neutral' | 'progress' | 'success' | 'attention';
}

export interface DemoState {
  role: DemoRole;
  status: 'loading' | 'ready';
  agreements: DemoAgreement[];
  selectedId: string | null;
  error: string | null;
  lastMessage: string | null;
}

export interface DemoRoleGuidance {
  role: DemoRole;
  title: string;
  intro: string;
  steps: string[];
}

export interface DemoWalkthroughLinks {
  buyer: string;
  seller: string;
}

export const DEMO_ROUTE_PREFIX = '/demo/pacts';

export const DEMO_WALKTHROUGH_LINKS: DemoWalkthroughLinks = {
  buyer: `${DEMO_ROUTE_PREFIX}/buyer`,
  seller: `${DEMO_ROUTE_PREFIX}/seller`,
};

export const DEMO_DISCLAIMER =
  'Simulated demo only. These agreements are examples. Nothing is signed, sent, or recorded on Stellar, and no real funds or payments are involved.';

export const DEMO_WALLET_STATUS =
  'Wallet: not connected — not needed. This demo never asks you to connect a wallet, sign a transaction, or send funds.';

export const DEMO_LOADING_MESSAGE = 'Loading simulated agreements…';

export const DEMO_EMPTY_MESSAGE =
  'No simulated agreements are loaded. Reset the demo to restore the example agreements.';

/**
 * Machine-readable safety contract for the demo feature. Tests assert these values and also
 * scan the feature source for wallet, network, or Soroban imports.
 */
export const DEMO_SAFETY_CONTRACT = {
  simulated: true,
  usesWallet: false,
  signsTransactions: false,
  callsNetwork: false,
  touchesContract: false,
} as const;

const STATUS_META: Record<DemoAgreementStatus, DemoStatusMeta> = {
  awaiting_seller: {
    status: 'awaiting_seller',
    label: 'Awaiting seller',
    icon: '○',
    description: 'The buyer has shared the simulated terms. The seller has not started yet.',
    tone: 'neutral',
  },
  in_progress: {
    status: 'in_progress',
    label: 'In progress',
    icon: '▶',
    description: 'The seller is working on the simulated deliverable.',
    tone: 'progress',
  },
  delivered: {
    status: 'delivered',
    label: 'Delivered',
    icon: '✓',
    description: 'The seller marked the deliverable as ready. The buyer can accept it or open a simulated concern.',
    tone: 'progress',
  },
  completed: {
    status: 'completed',
    label: 'Completed',
    icon: '★',
    description: 'The buyer accepted the simulated deliverable. This walkthrough step is complete.',
    tone: 'success',
  },
  disputed: {
    status: 'disputed',
    label: 'Concern open',
    icon: '!',
    description: 'The buyer opened a simulated concern. The seller can respond and re-deliver.',
    tone: 'attention',
  },
};

const ACTIONS_BY_ROLE_AND_STATUS: Record<DemoRole, Partial<Record<DemoAgreementStatus, DemoAction[]>>> = {
  buyer: {
    delivered: [
      {
        id: 'accept_delivery',
        label: 'Accept simulated delivery',
        description: 'Mark the simulated deliverable as accepted. Nothing is signed or sent.',
        nextStatus: 'completed',
      },
      {
        id: 'open_concern',
        label: 'Open a simulated concern',
        description: 'Flag a problem with the simulated deliverable so the seller can respond.',
        nextStatus: 'disputed',
      },
    ],
    disputed: [
      {
        id: 'accept_resolution',
        label: 'Accept simulated resolution',
        description: 'Close the simulated concern and mark the agreement complete.',
        nextStatus: 'completed',
      },
    ],
  },
  seller: {
    awaiting_seller: [
      {
        id: 'start_work',
        label: 'Start simulated work',
        description: 'Move the simulated agreement into progress. No wallet or signature is needed.',
        nextStatus: 'in_progress',
      },
    ],
    in_progress: [
      {
        id: 'mark_delivered',
        label: 'Mark as simulated delivered',
        description: 'Tell the buyer the simulated deliverable is ready for review.',
        nextStatus: 'delivered',
      },
    ],
    disputed: [
      {
        id: 'respond_to_concern',
        label: 'Respond and re-deliver',
        description: 'Address the simulated concern and mark the deliverable ready again.',
        nextStatus: 'delivered',
      },
    ],
  },
};

export function getStatusMeta(status: DemoAgreementStatus): DemoStatusMeta {
  return STATUS_META[status];
}

export function getAvailableActions(role: DemoRole, status: DemoAgreementStatus): DemoAction[] {
  return ACTIONS_BY_ROLE_AND_STATUS[role][status] ?? [];
}

export function getRoleGuidance(role: DemoRole): DemoRoleGuidance {
  if (role === 'buyer') {
    return {
      role: 'buyer',
      title: 'Buyer walkthrough',
      intro:
        'Follow a simulated agreement from the buyer side. You can review a delivered item, accept it, or open a concern. No wallet connection is required.',
      steps: [
        'Pick a simulated agreement from the list.',
        'Read the deliverable and the simulated status.',
        'When the seller marks it delivered, accept it or open a simulated concern.',
        'Switch to the seller walkthrough to move an agreement forward.',
      ],
    };
  }

  return {
    role: 'seller',
    title: 'Seller walkthrough',
    intro:
      'Follow a simulated agreement from the seller side. You can start work, mark a deliverable ready, and respond to a concern. No wallet connection is required.',
    steps: [
      'Pick a simulated agreement from the list.',
      'Start simulated work on an agreement that is awaiting the seller.',
      'Mark the simulated deliverable as ready for buyer review.',
      'Switch to the buyer walkthrough to accept delivery or open a concern.',
    ],
  };
}

export function getWalkthroughLinks(): DemoWalkthroughLinks {
  return { ...DEMO_WALKTHROUGH_LINKS };
}

/**
 * Maps a browser path to a demo role. Returns null for paths outside the demo.
 * `/demo/pacts` opens the buyer walkthrough by default.
 */
export function parseDemoRoute(pathname: string): DemoRole | null {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === DEMO_ROUTE_PREFIX) return 'buyer';
  if (normalized === `${DEMO_ROUTE_PREFIX}/buyer`) return 'buyer';
  if (normalized === `${DEMO_ROUTE_PREFIX}/seller`) return 'seller';
  return null;
}

export function createInitialDemoState(role: DemoRole): DemoState {
  return {
    role,
    status: 'loading',
    agreements: [],
    selectedId: null,
    error: null,
    lastMessage: null,
  };
}

export function createReadyDemoState(role: DemoRole): DemoState {
  const agreements = cloneDemoAgreements();
  return {
    role,
    status: 'ready',
    agreements,
    selectedId: agreements[0]?.id ?? null,
    error: null,
    lastMessage: null,
  };
}

export function selectDemoAgreement(state: DemoState, agreementId: string): DemoState {
  if (!state.agreements.some((agreement) => agreement.id === agreementId)) {
    return { ...state, error: `Simulated agreement "${agreementId}" was not found.` };
  }
  return { ...state, selectedId: agreementId, error: null };
}

export function applyDemoAction(
  state: DemoState,
  agreementId: string,
  actionId: DemoActionId,
): DemoState {
  if (state.status !== 'ready') {
    return { ...state, error: 'The demo is still loading. Try again in a moment.' };
  }

  const agreement = state.agreements.find((item) => item.id === agreementId);
  if (!agreement) {
    return { ...state, error: `Simulated agreement "${agreementId}" was not found.` };
  }

  const action = getAvailableActions(state.role, agreement.status).find(
    (candidate) => candidate.id === actionId,
  );
  if (!action) {
    return {
      ...state,
      error: `That action is not available for the ${state.role} at status "${getStatusMeta(agreement.status).label}".`,
    };
  }

  const nextAgreements = state.agreements.map((item) =>
    item.id === agreementId ? { ...item, status: action.nextStatus } : item,
  );

  return {
    ...state,
    agreements: nextAgreements,
    error: null,
    lastMessage: `Simulated update: "${agreement.title}" is now ${getStatusMeta(action.nextStatus).label}. Nothing was signed or sent on-chain.`,
  };
}

export function dismissDemoError(state: DemoState): DemoState {
  return { ...state, error: null };
}

export function resetDemoState(role: DemoRole): DemoState {
  return createReadyDemoState(role);
}

export function getDemoSummary(agreements: DemoAgreement[]): {
  total: number;
  completed: number;
  open: number;
} {
  return {
    total: agreements.length,
    completed: agreements.filter((agreement) => agreement.status === 'completed').length,
    open: agreements.filter((agreement) => agreement.status !== 'completed').length,
  };
}
