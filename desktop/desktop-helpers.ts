export function daemonUrl(port: number): string {
  return `http://127.0.0.1:${port}`
}

export function restartDelayMs(attempt: number): number {
  return Math.min(8000, 500 * 2 ** Math.max(0, attempt))
}

