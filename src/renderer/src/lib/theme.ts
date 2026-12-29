import { useEffect, useState } from 'react'
import {
  DEFAULT_THEME_MODE,
  ROBLUE_THEME_TOKENS,
  resolveThemeMode,
  type ThemeMode,
  type ThemePreference
} from '@shared/themeTokens'

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function getDocumentThemeMode(): ThemeMode {
  if (typeof document === 'undefined') {
    return DEFAULT_THEME_MODE
  }
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
}

export function applyDocumentTheme(preference: ThemePreference): ThemeMode {
  const mode = resolveThemeMode(preference, getSystemPrefersDark())
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = mode
    const themeMeta = document.querySelector('meta[name="theme-color"]')
    if (themeMeta) {
      themeMeta.setAttribute('content', ROBLUE_THEME_TOKENS[mode].window.background)
    }
  }
  return mode
}

export function useResolvedThemeMode(): ThemeMode {
  const [mode, setMode] = useState<ThemeMode>(() => getDocumentThemeMode())

  useEffect(() => {
    setMode(getDocumentThemeMode())
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return
    }
    const observer = new MutationObserver(() => {
      setMode(getDocumentThemeMode())
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    })
    return () => {
      observer.disconnect()
    }
  }, [])

  return mode
}
