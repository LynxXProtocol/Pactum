'use client';

import { StrictMode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Buffer } from 'buffer';
import App from '../../frontend/src/App';
import { queryClient } from '../../frontend/src/lib/queryClient';
import { WalletProvider } from '../../frontend/src/context/WalletContext';
import { ThemeProvider } from '../../frontend/src/context/ThemeContext';
import { IndexerModeProvider } from '../../frontend/src/context/IndexerModeContext';
import { initSentry } from '../../frontend/src/lib/sentry';
import { SentryErrorBoundary } from '../../frontend/src/components/SentryErrorBoundary';

if (typeof window !== 'undefined') {
  (window as typeof window & { Buffer: typeof Buffer }).Buffer = Buffer;
  initSentry();
}

export default function Pactum() {
  return (
    <SentryErrorBoundary>
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <WalletProvider>
            <ThemeProvider>
              <IndexerModeProvider>
                <App />
              </IndexerModeProvider>
            </ThemeProvider>
          </WalletProvider>
        </QueryClientProvider>
      </StrictMode>
    </SentryErrorBoundary>
  );
}
