import { create } from 'zustand'
import type {
  Approval,
  DaemonMeta,
  HarnessEvent,
  Message,
  ModelProtocol,
  Resource,
  Run,
  Schedule,
  Session,
  SettingsState,
  Task,
  ToolCallRecord,
  WireState,
} from '../shared/protocol'

export type SettingsSection = 'models' | 'external' | 'workspace' | 'about'
export type ViewMode = 'assistant' | 'developer'
export type MobileDrawer = 'none' | 'sidebar' | 'aside'
export type AuthStatus = 'checking' | 'ok' | 'locked'
export type ActiveSpace = 'chat' | 'goals' | 'automations' | 'capabilities' | 'memory'

export interface Toast {
  id: string
  level: 'info' | 'warn' | 'error'
  text: string
  at: number
}

function loadViewMode(): ViewMode {
  try {
    const saved = localStorage.getItem('telos-view-mode')
    if (saved === 'developer' || saved === 'assistant') return saved
  } catch {
    // 忽略受限存储环境
  }
  return 'assistant'
}

function persistViewMode(mode: ViewMode): void {
  try {
    localStorage.setItem('telos-view-mode', mode)
  } catch {
    // 忽略受限存储环境
  }
}

interface State {
  authStatus: AuthStatus
  authRequired: boolean
  connected: boolean
  meta: DaemonMeta | null
  sessions: Session[]
  messages: Record<string, Message>
  tools: Record<string, ToolCallRecord>
  tasks: Record<string, Task>
  resources: Record<string, Resource>
  runs: Record<string, Run>
  approvals: Record<string, Approval>
  schedules: Record<string, Schedule>
  activeSessionId: string | null
  hydrated: boolean
  toasts: Toast[]
  settingsOpen: boolean
  settingsSection: SettingsSection
  pendingAddProtocol: ModelProtocol | null
  settings: SettingsState | null
  asideCollapsed: boolean
  mobileDrawer: MobileDrawer
  activeSpace: ActiveSpace
  viewMode: ViewMode
  hydrate(state: WireState, meta: DaemonMeta): void
  apply(ev: HarnessEvent): void
  setAuth(status: AuthStatus, required?: boolean): void
  setConnected(v: boolean): void
  setActive(id: string): void
  dismissToast(id: string): void
  notify(level: Toast['level'], text: string): void
  setSettingsOpen(v: boolean): void
  openSettings(section?: SettingsSection, addProtocol?: ModelProtocol): void
  clearPendingAddProtocol(): void
  setSettings(s: SettingsState | null): void
  toggleAside(): void
  setMobileDrawer(drawer: MobileDrawer): void
  toggleMobileDrawer(drawer: Exclude<MobileDrawer, 'none'>): void
  setActiveSpace(space: ActiveSpace): void
  setViewMode(mode: ViewMode): void
  toggleViewMode(): void
}

function keyBy<T>(rows: T[], key: (row: T) => string): Record<string, T> {
  const out: Record<string, T> = {}
  for (const row of rows) out[key(row)] = row
  return out
}

export const useStore = create<State>()((set, get) => ({
  authStatus: 'checking',
  authRequired: false,
  connected: false,
  meta: null,
  sessions: [],
  messages: {},
  tools: {},
  tasks: {},
  resources: {},
  runs: {},
  approvals: {},
  schedules: {},
  activeSessionId: null,
  hydrated: false,
  toasts: [],
  settingsOpen: false,
  settingsSection: 'models',
  pendingAddProtocol: null,
  settings: null,
  asideCollapsed: false,
  mobileDrawer: 'none',
  activeSpace: 'chat',
  viewMode: loadViewMode(),

  setSettingsOpen(v) {
    set({ settingsOpen: v, ...(!v ? { pendingAddProtocol: null } : {}) })
  },

  openSettings(section, addProtocol) {
    set({
      settingsOpen: true,
      mobileDrawer: 'none',
      ...(section ? { settingsSection: section } : {}),
      pendingAddProtocol: addProtocol ?? null,
    })
  },

  clearPendingAddProtocol() {
    set({ pendingAddProtocol: null })
  },

  setSettings(s) {
    set({ settings: s })
  },

  toggleAside() {
    set({ asideCollapsed: !get().asideCollapsed })
  },

  setMobileDrawer(drawer) {
    set({ mobileDrawer: drawer })
  },

  toggleMobileDrawer(drawer) {
    set({ mobileDrawer: get().mobileDrawer === drawer ? 'none' : drawer })
  },

  setActiveSpace(space) {
    set({ activeSpace: space, mobileDrawer: 'none' })
  },

  setViewMode(mode) {
    persistViewMode(mode)
    set({ viewMode: mode })
  },

  toggleViewMode() {
    const next: ViewMode = get().viewMode === 'assistant' ? 'developer' : 'assistant'
    persistViewMode(next)
    set({ viewMode: next })
  },

  hydrate(state, meta) {
    const sessions = state.sessions
    const current = get().activeSessionId
    const stillThere = current && sessions.some((s) => s.id === current)
    set({
      meta,
      sessions,
      messages: keyBy(state.messages, (m) => m.id),
      tools: keyBy(state.tools, (t) => t.callId),
      tasks: keyBy(state.tasks, (t) => t.id),
      resources: keyBy(state.resources, (r) => r.id),
      runs: keyBy(state.runs, (r) => r.id),
      approvals: keyBy(state.approvals, (a) => a.id),
      schedules: keyBy(state.schedules ?? [], (sc) => sc.id),
      activeSessionId: stillThere ? current : (sessions[0]?.id ?? null),
      hydrated: true,
    })
  },

  apply(ev) {
    const s = get()
    switch (ev.type) {
      case 'session.upsert': {
        const session = ev.payload as Session
        const rest = s.sessions.filter((x) => x.id !== session.id)
        set({ sessions: [session, ...rest].sort((a, b) => b.updatedAt - a.updatedAt) })
        break
      }
      case 'session.removed': {
        const { id } = ev.payload as { id: string }
        const sessions = s.sessions.filter((x) => x.id !== id)
        const drop = <T extends { sessionId?: string | null }>(rows: Record<string, T>) => {
          const next: Record<string, T> = {}
          for (const [key, row] of Object.entries(rows)) if (row.sessionId !== id) next[key] = row
          return next
        }
        set({
          sessions,
          messages: drop(s.messages),
          tools: drop(s.tools),
          tasks: drop(s.tasks),
          runs: drop(s.runs),
          approvals: drop(s.approvals),
          activeSessionId: s.activeSessionId === id ? (sessions[0]?.id ?? null) : s.activeSessionId,
        })
        break
      }
      case 'message.upsert': {
        const message = ev.payload as Message
        set({ messages: { ...s.messages, [message.id]: message } })
        break
      }
      case 'message.delta': {
        const p = ev.payload as { messageId: string; delta: string }
        const current = s.messages[p.messageId]
        if (!current) break
        set({ messages: { ...s.messages, [p.messageId]: { ...current, text: current.text + p.delta } } })
        break
      }
      case 'tool.started':
      case 'tool.finished': {
        const tool = ev.payload as ToolCallRecord
        set({ tools: { ...s.tools, [tool.callId]: tool } })
        break
      }
      case 'task.upsert': {
        const task = ev.payload as Task
        set({ tasks: { ...s.tasks, [task.id]: task } })
        break
      }
      case 'resource.upsert': {
        const resource = ev.payload as Resource
        set({ resources: { ...s.resources, [resource.id]: resource } })
        break
      }
      case 'resource.removed': {
        const { id } = ev.payload as { id: string }
        const next = { ...s.resources }
        delete next[id]
        set({ resources: next })
        break
      }
      case 'run.started':
      case 'run.finished': {
        const run = ev.payload as Run
        set({ runs: { ...s.runs, [run.id]: run } })
        break
      }
      case 'approval.requested':
      case 'approval.resolved': {
        const approval = ev.payload as Approval
        set({ approvals: { ...s.approvals, [approval.id]: approval } })
        break
      }
      case 'schedule.upsert': {
        const schedule = ev.payload as Schedule
        set({ schedules: { ...s.schedules, [schedule.id]: schedule } })
        break
      }
      case 'schedule.removed': {
        const { id } = ev.payload as { id: string }
        const next = { ...s.schedules }
        delete next[id]
        set({ schedules: next })
        break
      }
      case 'notice': {
        const p = ev.payload as { level: 'info' | 'warn' | 'error'; text: string }
        const toast: Toast = { id: `toast-${ev.seq}-${Date.now()}`, level: p.level, text: p.text, at: Date.now() }
        set({ toasts: [...s.toasts.slice(-2), toast] })
        break
      }
      default:
        break
    }
  },

  setAuth(status, required) {
    set((prev) => ({
      authStatus: status,
      authRequired: required ?? prev.authRequired,
      ...(status === 'locked' ? { connected: false, settingsOpen: false } : {}),
    }))
  },

  setConnected(v) {
    set({ connected: v })
  },

  setActive(id) {
    set({ activeSessionId: id, activeSpace: 'chat', mobileDrawer: 'none' })
  },

  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) })
  },

  notify(level, text) {
    const toast: Toast = { id: `toast-local-${Date.now()}`, level, text, at: Date.now() }
    set({ toasts: [...get().toasts.slice(-2), toast] })
  },
}))

export function sessionMessages(messages: Record<string, Message>, sessionId: string | null): Message[] {
  if (!sessionId) return []
  return Object.values(messages)
    .filter((m) => m.sessionId === sessionId)
    .sort((a, b) => a.seq - b.seq)
}

export function sessionTools(tools: Record<string, ToolCallRecord>, sessionId: string | null): ToolCallRecord[] {
  if (!sessionId) return []
  return Object.values(tools)
    .filter((t) => t.sessionId === sessionId)
    .sort((a, b) => a.seq - b.seq)
}

export function taskList(tasks: Record<string, Task>): Task[] {
  return Object.values(tasks).sort((a, b) => {
    const order = { running: 0, blocked: 1, pending: 2, completed: 3, cancelled: 4 } as const
    return order[a.phase] - order[b.phase] || b.updatedAt - a.updatedAt
  })
}

export function resourceList(resources: Record<string, Resource>): Resource[] {
  const order: Record<Resource['kind'], number> = {
    model: 0,
    agent: 1,
    tool: 2,
    skill: 3,
    mcp: 4,
    device: 5,
  }
  return Object.values(resources).sort(
    (a, b) => order[a.kind] - order[b.kind] || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name),
  )
}

export function scheduleList(schedules: Record<string, Schedule>): Schedule[] {
  return Object.values(schedules).sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.updatedAt - a.updatedAt)
}
