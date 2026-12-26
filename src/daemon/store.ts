import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type {
  Approval,
  EventType,
  HarnessEvent,
  Message,
  Resource,
  Run,
  Schedule,
  Session,
  SpaceSummary,
  Task,
  ToolCallRecord,
  WireState,
} from '../shared/protocol'
import { dataFile } from './config'
import type { SessionSummary } from './history'

export interface State {
  seq: number
  sessions: Record<string, Session>
  summaries: Record<string, SessionSummary>
  messages: Record<string, Message>
  tools: Record<string, ToolCallRecord>
  tasks: Record<string, Task>
  resources: Record<string, Resource>
  runs: Record<string, Run>
  approvals: Record<string, Approval>
  schedules: Record<string, Schedule>
  spaces: Record<string, SpaceSummary>
}

export function emptyState(): State {
  return {
    seq: 0,
    sessions: {},
    summaries: {},
    messages: {},
    tools: {},
    tasks: {},
    resources: {},
    runs: {},
    approvals: {},
    schedules: {},
    spaces: {},
  }
}

export function newId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`
}

/**
 * 唯一的状态推导入口。
 * 约束：纯函数、同步、无副作用；每条事件都携带「完整的后置对象」，
 * 而不是增量 diff —— 这样重放与实时推送走的是同一段代码。
 */
export function applyEvent(state: State, ev: HarnessEvent): void {
  const p = ev.payload as never
  switch (ev.type) {
    case 'session.upsert': {
      const s = p as Session
      state.sessions[s.id] = s
      break
    }
    case 'session.summary': {
      const summary = p as SessionSummary
      state.summaries[summary.sessionId] = summary
      break
    }
    case 'session.removed': {
      const { id } = p as { id: string }
      delete state.sessions[id]
      delete state.summaries[id]
      for (const m of Object.values(state.messages)) if (m.sessionId === id) delete state.messages[m.id]
      for (const t of Object.values(state.tools)) if (t.sessionId === id) delete state.tools[t.callId]
      for (const t of Object.values(state.tasks)) if (t.sessionId === id) delete state.tasks[t.id]
      for (const r of Object.values(state.runs)) if (r.sessionId === id) delete state.runs[r.id]
      for (const a of Object.values(state.approvals)) if (a.sessionId === id) delete state.approvals[a.id]
      for (const sc of Object.values(state.schedules)) {
        if (sc.sessionId === id) state.schedules[sc.id] = { ...sc, sessionId: null }
      }
      break
    }
    case 'message.upsert': {
      const m = p as Message
      state.messages[m.id] = m
      break
    }
    case 'tool.started':
    case 'tool.finished': {
      const t = p as ToolCallRecord
      state.tools[t.callId] = t
      break
    }
    case 'task.upsert': {
      const t = p as Task
      state.tasks[t.id] = t
      break
    }
    case 'task.removed': {
      const { id } = p as { id: string }
      delete state.tasks[id]
      break
    }
    case 'resource.upsert': {
      const r = p as Resource
      state.resources[r.id] = r
      break
    }
    case 'resource.removed': {
      const { id } = p as { id: string }
      delete state.resources[id]
      break
    }
    case 'run.started':
    case 'run.finished': {
      const r = p as Run
      state.runs[r.id] = r
      break
    }
    case 'approval.requested':
    case 'approval.resolved': {
      const a = p as Approval
      state.approvals[a.id] = a
      break
    }
    case 'schedule.upsert': {
      const sc = p as Schedule
      state.schedules[sc.id] = sc
      break
    }
    case 'schedule.removed': {
      const { id } = p as { id: string }
      delete state.schedules[id]
      break
    }
    case 'space.upsert': {
      const sp = p as SpaceSummary
      state.spaces[sp.id] = sp
      break
    }
    case 'space.removed': {
      const { id } = p as { id: string }
      delete state.spaces[id]
      break
    }
    case 'state.snapshot': {
      const snap = p as Partial<Omit<State, 'seq'>>
      Object.assign(state, {
        sessions: snap.sessions ?? {},
        summaries: snap.summaries ?? {},
        messages: snap.messages ?? {},
        tools: snap.tools ?? {},
        tasks: snap.tasks ?? {},
        resources: snap.resources ?? {},
        runs: snap.runs ?? {},
        approvals: snap.approvals ?? {},
        schedules: snap.schedules ?? {},
        spaces: snap.spaces ?? {},
      })
      break
    }
    case 'notice':
      break
    default:
      break
  }
  state.seq = Math.max(state.seq, ev.seq)
}

export function toWireState(state: State): WireState {
  return {
    seq: state.seq,
    sessions: Object.values(state.sessions).sort((a, b) => b.updatedAt - a.updatedAt),
    messages: Object.values(state.messages).sort((a, b) => a.seq - b.seq),
    tools: Object.values(state.tools).sort((a, b) => a.seq - b.seq),
    tasks: Object.values(state.tasks).sort((a, b) => b.createdAt - a.createdAt),
    resources: Object.values(state.resources).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)),
    runs: Object.values(state.runs).sort((a, b) => a.startedAt - b.startedAt),
    approvals: Object.values(state.approvals).sort((a, b) => a.seq - b.seq),
    schedules: Object.values(state.schedules).sort((a, b) => b.updatedAt - a.updatedAt),
    spaces: Object.values(state.spaces).sort((a, b) => b.updatedAt - a.updatedAt),
  }
}

type Listener = (ev: HarnessEvent) => void

export class EventStore {
  readonly state: State = emptyState()
  private readonly listeners = new Set<Listener>()
  private readonly logPath: string
  private lines = 0

  constructor() {
    this.logPath = dataFile('events.ndjson')
    this.load()
  }

  private load(): void {
    if (!existsSync(this.logPath)) {
      writeFileSync(this.logPath, '', { encoding: 'utf8', mode: 0o600 })
      return
    }
    const raw = readFileSync(this.logPath, 'utf8')
    const rows = raw.split('\n')
    let applied = 0
    for (const row of rows) {
      if (!row.trim()) continue
      this.lines += 1
      try {
        const ev = JSON.parse(row) as HarnessEvent
        applyEvent(this.state, ev)
        applied += 1
      } catch {
        // 进程被强杀时最后一行可能不完整，跳过即可，不影响前面的事件
      }
    }
    this.state.seq = Math.max(this.state.seq, applied)
  }

  compactIfNeeded(maxLines = 5000): void {
    if (this.lines < maxLines) return
    const snap: Omit<State, 'seq'> = {
      sessions: this.state.sessions,
      summaries: this.state.summaries,
      messages: this.state.messages,
      tools: this.state.tools,
      tasks: this.state.tasks,
      resources: this.state.resources,
      runs: this.state.runs,
      approvals: this.state.approvals,
      schedules: this.state.schedules,
      spaces: this.state.spaces,
    }
    const ev: HarnessEvent = {
      seq: this.state.seq + 1,
      ts: Date.now(),
      type: 'state.snapshot',
      payload: snap,
    }
    const tmp = `${this.logPath}.tmp`
    writeFileSync(tmp, `${JSON.stringify(ev)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, this.logPath)
    this.lines = 1
    applyEvent(this.state, ev)
  }

  append(type: EventType, payload: unknown, sessionId?: string): HarnessEvent {
    const ev: HarnessEvent = {
      seq: this.state.seq + 1,
      ts: Date.now(),
      type,
      payload,
      ...(sessionId ? { sessionId } : {}),
    }
    applyEvent(this.state, ev)
    appendFileSync(this.logPath, `${JSON.stringify(ev)}\n`, 'utf8')
    this.lines += 1
    // 摘要是 daemon 内部的派生状态，不向客户端广播。
    if (type !== 'session.summary') this.broadcast(ev)
    return ev
  }

  broadcast(ev: HarnessEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(ev)
      } catch {
        // 单个终端出错不能影响其它终端
      }
    }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
}
