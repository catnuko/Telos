export interface ReleaseAsset {
  name: string
  browser_download_url: string
}

export function daemonUrl(port: number): string {
  return `http://127.0.0.1:${port}`
}

export function restartDelayMs(attempt: number): number {
  return Math.min(8000, 500 * 2 ** Math.max(0, attempt))
}

export function pickWindowsOpencodeAsset(assets: ReleaseAsset[]): ReleaseAsset | null {
  return assets.find((asset) => asset.name === 'opencode-windows-x64.zip') ?? null
}

export function pickMacOpencodeAsset(assets: ReleaseAsset[], arch = process.arch): ReleaseAsset | null {
  if (arch !== 'x64' && arch !== 'arm64') return null
  return assets.find((asset) => asset.name === `opencode-darwin-${arch}.zip`) ?? null
}
