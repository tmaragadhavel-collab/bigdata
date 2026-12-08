/**
 * hooks/useTheme.ts
 *
 * Dark is the default (the dashboard is presented on a projector). The choice is
 * written to <html data-theme> so CSS variables and the Recharts palette switch
 * together, and remembered in localStorage.
 *
 * Dark mode is a SELECTED palette, not an automatic inversion: the chart colours
 * have their own validated steps per mode in utils/chartTheme.ts.
 */

import { useCallback, useEffect, useState } from 'react';

import type { ThemeMode } from '@/utils/chartTheme';

const STORAGE_KEY = 'tpm-dashboard-theme';

function readStoredTheme(): ThemeMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Private mode / blocked storage: fall through to the default.
  }
  return 'dark';
}

export function useTheme(): { theme: ThemeMode; toggleTheme: () => void } {
  const [theme, setTheme] = useState<ThemeMode>(readStoredTheme);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Not fatal - the theme still applies for this session.
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  }, []);

  return { theme, toggleTheme };
}
