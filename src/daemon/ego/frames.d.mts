export class Frames {
  constructor(stream?: boolean)
  readonly seq: number
  clear(): void
  interact(now?: number): void
  read(
    check: () => Promise<string>,
    capture: (changed: boolean) => Promise<Buffer | null>,
    clientSeq?: number,
    now?: number,
  ): Promise<{ seq: number; data: Buffer | null }>
}
