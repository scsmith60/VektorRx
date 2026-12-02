import { useEffect } from 'react'
import type { ThemeMode } from '../services/storage'

/** Applies the theme to <html data-theme> and keeps it in sync with prefs. Dark is the default (brand). */
export function useTheme(theme: ThemeMode): void {
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
}

export function initialTheme(): ThemeMode {
  try {
    const raw = localStorage.getItem('vektorrx.v1.prefs')
    const parsed = raw ? (JSON.parse(raw) as { theme?: string }) : {}
    return parsed.theme === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}
