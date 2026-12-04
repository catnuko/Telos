export type Theme = 'dark' | 'light'

const KEY = 'telos-theme'

export function getTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // 隐私模式下 localStorage 可能不可用，退回默认暗色
  }
  return 'dark'
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', theme)
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    // 存不下就只管当前会话
  }
}

export function initTheme(): Theme {
  const theme = getTheme()
  applyTheme(theme)
  return theme
}
