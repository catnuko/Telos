export interface TelosDesktopApi {
  platform: string
}

export function getDesktopApi(): TelosDesktopApi | null {
  if (typeof window === 'undefined') return null
  return (window as Window & { telosDesktop?: TelosDesktopApi }).telosDesktop ?? null
}
