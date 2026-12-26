export type Owner = 'agent' | 'mobile' | 'mac' | 'closed'
export class SpaceControl {
  readonly owner: Owner
  readonly epoch: number
  run<T>(actor: Owner | 'viewer', work: () => Promise<T>): Promise<T>
  transfer<T>(from: Owner, to: Owner, refresh: () => Promise<T>): Promise<T>
  stop(ended?: boolean): void
}
