export interface DesktopInstallResult {
  ok: boolean
  output: string
}

export interface DesktopProgress {
  message: string
  percent?: number
}

export interface TelosDesktopApi {
  installOpencode: () => Promise<DesktopInstallResult>
  chooseOpencode: () => Promise<DesktopInstallResult>
  onOpencodeProgress?: (listener: (progress: DesktopProgress) => void) => () => void
}

export function getDesktopApi(): TelosDesktopApi | null {
  if (typeof window === 'undefined') return null
  return (window as Window & { telosDesktop?: TelosDesktopApi }).telosDesktop ?? null
}
