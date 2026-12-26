import type { Message, Task, ToolCallRecord } from './protocol'
interface Item { id: string; topic: string; known: string; missing: string; important: boolean; due: number; asked: boolean }
interface Input {
  mode: string; zone: string; now: number; busy: boolean; sessionId: string
  messages: Message[]; tasks: Task[]; tools: ToolCallRecord[]
  receipts: Record<string, {next?: number; closed?: boolean}>
}
interface Plan { candidate: Item; recent: string[][]; latest: string }
declare const followUps: {
  modes: string[]; instruction: string; review: string
  validate(args: unknown): string
  items(input: Input): Item[]
  decide(input: Input): Plan | null
  context(plan: Plan, memory: string, prefs: string, input: Input): string
  lookup(raw: string, plan: Plan, input: Input, memory: string): string | null
  parse(raw: string, plan: Plan, now: number): {question?: string; next?: number; closed?: boolean}
}
export = followUps
