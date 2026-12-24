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
    setAuthSession: (token: string, linked?: string[], options?: {
      address?: string; networkPassphrase?: string; expectedEpoch?: number;
    }) => void;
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

declare module 'host/walletSigning' {
  type WalletProviderName = 'freighter' | 'albedo' | 'ledger' | 'web3auth';
  export function signTransactionWithProvider(params: {
    provider: WalletProviderName;
    unsignedXdr: string;
    signerAddress: string;
    networkPassphrase?: string;
    intentId?: string;
    onStatusUpdate?: (message: string) => void;
  }): Promise<string>;
}

declare module 'host/walletSession' {
  export function signInWithFreighter(address: string, options?: {
    expectedEpoch?: number; expectedNetworkPassphrase?: string;
  }): Promise<{ token: string; linkedAddresses: string[]; address: string; networkPassphrase: string; epoch?: number }>;
}
