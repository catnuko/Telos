import { getDesktopApi } from './desktop'

export type Theme = 'dark' | 'light'
export type ThemePref = 'light' | 'dark' | 'auto'

const KEY = 'telos-theme'

export function getThemePref(): ThemePref {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark' || saved === 'auto') return saved
  } catch {
    // ignore storage failure
  }
  return 'auto'
}

export function resolveTheme(pref: ThemePref = getThemePref()): Theme {
  if (pref === 'dark') return 'dark'
  if (pref === 'light') return 'light'
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

export function getTheme(): Theme {
  return resolveTheme(getThemePref())
}

function syncNativeWindowTheme(pref: ThemePref): void {
  const desktop = getDesktopApi()
  desktop?.setWindowTheme?.(pref === 'auto' ? 'system' : pref)
}

function writeDomTheme(theme: Theme): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', theme)
  const themeColor = document.querySelector('meta[name="theme-color"]')
  if (themeColor) themeColor.setAttribute('content', theme === 'light' ? '#f2f5fa' : '#0c1118')
}

export function setThemePref(pref: ThemePref): Theme {
  try {
    localStorage.setItem(KEY, pref)
  } catch {
    // ignore storage failure
  }
  const resolved = resolveTheme(pref)
  writeDomTheme(resolved)
  syncNativeWindowTheme(pref)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('telos:themeChanged', { detail: { pref, resolved } }))
  }
  return resolved
}

export function applyTheme(theme: Theme): void {
  setThemePref(theme)
}

let mediaBound = false

export function initTheme(): Theme {
  const pref = getThemePref()
  const resolved = resolveTheme(pref)
  writeDomTheme(resolved)
  syncNativeWindowTheme(pref)
  if (!mediaBound && typeof window !== 'undefined' && window.matchMedia) {
    mediaBound = true
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener?.('change', () => {
      if (getThemePref() === 'auto') {
        const next = resolveTheme('auto')
        writeDomTheme(next)
        window.dispatchEvent(new CustomEvent('telos:themeChanged', { detail: { pref: 'auto', resolved: next } }))
      }
    })
  }
  return resolved
}
