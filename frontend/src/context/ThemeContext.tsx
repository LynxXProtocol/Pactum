import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react';

// Preserve the context API for consumers while the product uses one light theme.
export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
}
const ThemeContext = createContext<ThemeContextValue | null>(null);
export function resolveTheme(_preference: ThemePreference): ResolvedTheme {
  return 'light';
}
export function applyTheme(_theme: ResolvedTheme) {
  const root = document.documentElement;
  document.getElementById('pactum-theme-variables')?.remove();
  root.dataset.theme = 'light';
  root.classList.remove('dark');
  root.style.colorScheme = 'light';
}
const value: ThemeContextValue = {
  preference: 'light',
  resolvedTheme: 'light',
  setPreference: () => applyTheme('light'),
};
export function ThemeProvider({ children }: { children: ReactNode }) {
  useLayoutEffect(() => {
    applyTheme('light');
  }, []);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider');
  return context;
}
