/// <reference types="vite/client" />

// Ambient declarations for modules resolved at runtime by Module Federation, which TypeScript
// cannot see through statically. Kept intentionally narrow (only the exports this remote
// actually imports) rather than `declare module 'host/*'`, so a typo or a real drift from the
// host's exposed API surface still shows up as a type error here.
//
// Deliberately no top-level import/export in this file: that would make it a module, and a
// module's `declare module 'literal'` blocks stop being seen as global ambient declarations
// under this project's compiler options (confirmed empirically). Use inline `import('pkg').Type`
// instead.
declare module 'host/WalletContext' {
  type WalletProviderName = 'freighter' | 'albedo' | 'ledger';
  type WalletErrorCode =
    'NOT_INSTALLED' | 'CONNECTION_REJECTED' | 'NETWORK_MISMATCH' | 'INVALID_ADDRESS' | 'UNKNOWN';

  export interface WalletContextType {
    address: string | null;
    authToken: string | null;
    provider: WalletProviderName | null;
    network?: string | null;
    networkPassphrase?: string | null;
    supportedNetwork?: boolean;
    sessionEpoch?: number;
    sessionStatus?: 'disconnected' | 'connected' | 'network_mismatch' | 'locked' | 'invalidated';
    isConnected: boolean;
    isInstalled: boolean;
    isConnecting: boolean;
    error: string | null;
    errorCode: WalletErrorCode | null;
    authToken: string | null;
    linkedAddresses: string[];
    capabilities?: { transaction: boolean; authEntry: boolean; message: boolean } | null;
    connectWallet: (provider?: WalletProviderName) => Promise<void>;
    disconnectWallet: () => void;
    clearError: () => void;
    contextModuleId: string;
  }
  export function useWallet(): WalletContextType;
  export function WalletProvider(props: {
    children: import('react').ReactNode;
  }): import('react').ReactElement;
}

declare module 'host/queryClient' {
  import type { QueryClient } from '@tanstack/react-query';
  export const queryClient: QueryClient;
}

// PACT-123 / #455: the host exposes its seller profile presentation module so the
// dashboard remote reuses the exact same contract parser, privacy guard and UI.
// Kept narrow to the only prop this remote supplies (`address`).
declare module 'host/SellerProfilePanel' {
  export default function SellerProfilePanel(props: {
    address: string | null;
  }): import('react').ReactElement;
}
