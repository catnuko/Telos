export interface Connection {
  readonly connected: boolean
  close(reason?: string): void
  call<T>(input: Record<string, unknown>): Promise<T>
}
export function connectEgo(binary: string, worker: string, timeoutMs?: number): Connection
export const serve: string
