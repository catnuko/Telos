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
  return 'light'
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

function writeDomTheme(theme: Theme): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', theme)
  const themeColor = document.querySelector('meta[name="theme-color"]')
  if (themeColor) themeColor.setAttribute('content', theme === 'light' ? '#ffffff' : '#000000')
}

export function setThemePref(pref: ThemePref): Theme {
  try {
    localStorage.setItem(KEY, pref)
  } catch {
    // ignore storage failure
  }
  const resolved = resolveTheme(pref)
  writeDomTheme(resolved)
  return resolved
}

export function applyTheme(theme: Theme): void {
  setThemePref(theme)
}

let mediaBound = false

export function initTheme(): Theme {
  const resolved = resolveTheme(getThemePref())
  writeDomTheme(resolved)
  if (!mediaBound && typeof window !== 'undefined' && window.matchMedia) {
    mediaBound = true
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener?.('change', () => {
      if (getThemePref() === 'auto') {
        writeDomTheme(resolveTheme('auto'))
      }
    })
  }
  return resolved
}
