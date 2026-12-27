import type { ReactNode } from 'react';
import '../../frontend/src/index.css';
import '../../frontend/src/App.css';
import '../../frontend/src/WorkspaceTheme.css';

export const metadata = { title: 'Pactum', description: 'Pactum on Stellar' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
