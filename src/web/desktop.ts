export interface TelosDesktopApi {
  platform: string
  setWindowTheme?: (pref: 'light' | 'dark' | 'system') => void
  setBadgeCount?: (count: number) => void
  onCommand?: (callback: (cmd: string) => void) => () => void
}

export function getDesktopApi(): TelosDesktopApi | null {
  if (typeof window === 'undefined') return null
  return (window as Window & { telosDesktop?: TelosDesktopApi }).telosDesktop ?? null
}
