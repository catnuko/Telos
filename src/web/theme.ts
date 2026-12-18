export type Theme = 'dark' | 'light'

const KEY = 'telos-theme'

export function getTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // 隐私模式下 localStorage 可能不可用，退回默认晴空浅色
  }
  return 'light'
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', theme)
  const themeColor = document.querySelector('meta[name="theme-color"]')
  if (themeColor) themeColor.setAttribute('content', theme === 'light' ? '#f4f8fc' : '#0f151e')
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
