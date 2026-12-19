import { create } from 'zustand'
import type {
  Approval,
  DaemonMeta,
  HarnessEvent,
  LiveBrowserState,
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

export type SettingsSection = 'models' | 'external' | 'mobile' | 'workspace' | 'about'
export type MobileDrawer = 'none' | 'sidebar'
export type AuthStatus = 'checking' | 'ok' | 'locked'
export type ActiveSpace = 'chat' | 'goals' | 'automations' | 'capabilities' | 'memory'
export type LiveWorkspaceTab = 'browser' | 'terminal'
export type AssistantMenuTab = 'tasks' | 'guard' | 'browser' | 'schedules' | 'identity'

export interface Toast {
  id: string
  level: 'info' | 'warn' | 'error'
  text: string
  at: number
}

const ASSISTANT_NAME_KEY = 'telos_assistant_name'

function saveAssistantNameCache(name: string): void {
  try {
    localStorage.setItem(ASSISTANT_NAME_KEY, name)
  } catch {
    // ignore storage failure
  }
}

function loadAssistantName(): string {
  try {
    const saved = localStorage.getItem(ASSISTANT_NAME_KEY)?.trim()
    return saved || '小海豚'
  } catch {
    return '小海豚'
  }
}

interface State {
  authStatus: AuthStatus
  authRequired: boolean
  connected: boolean
  kickedReason: string | null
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
  mobileDrawer: MobileDrawer
  activeSpace: ActiveSpace
  assistantName: string
  assistantSheetOpen: boolean
  assistantMenuTab: AssistantMenuTab
  liveBrowser: LiveBrowserState | null
  liveWorkspaceOpen: boolean
  liveWorkspaceTab: LiveWorkspaceTab
  composerFocused: boolean
  hydrate(state: WireState, meta: DaemonMeta): void
  apply(ev: HarnessEvent): void
  setAuth(status: AuthStatus, required?: boolean): void
  setConnected(v: boolean): void
  setKickedReason(reason: string | null): void
  setActive(id: string): void
  dismissToast(id: string): void
  notify(level: Toast['level'], text: string): void
  setSettingsOpen(v: boolean): void
  openSettings(section?: SettingsSection, addProtocol?: ModelProtocol): void
  clearPendingAddProtocol(): void
  setSettings(s: SettingsState | null): void
  setMobileDrawer(drawer: MobileDrawer): void
  toggleMobileDrawer(drawer: Exclude<MobileDrawer, 'none'>): void
  setActiveSpace(space: ActiveSpace): void
  setAssistantName(name: string): void
  openAssistantSheet(tab?: AssistantMenuTab): void
  closeAssistantSheet(): void
  setAssistantMenuTab(tab: AssistantMenuTab): void
  setLiveBrowser(state: LiveBrowserState): void
  setLiveWorkspaceOpen(open: boolean, tab?: LiveWorkspaceTab): void
  toggleLiveWorkspace(tab?: LiveWorkspaceTab): void
  setLiveWorkspaceTab(tab: LiveWorkspaceTab): void
  setComposerFocused(focused: boolean): void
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
  kickedReason: null,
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
  mobileDrawer: 'none',
  activeSpace: 'chat',
  assistantName: loadAssistantName(),
  assistantSheetOpen: false,
  assistantMenuTab: 'browser',
  liveBrowser: null,
  liveWorkspaceOpen: false,
  liveWorkspaceTab: 'browser',
  composerFocused: false,

  setSettingsOpen(v) {
    set({ settingsOpen: v, ...(!v ? { pendingAddProtocol: null } : {}) })
  },

  openSettings(section, addProtocol) {
    set({
      settingsOpen: true,
      assistantSheetOpen: false,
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

  setMobileDrawer(drawer) {
    set({ mobileDrawer: drawer })
  },

  toggleMobileDrawer(drawer) {
    set({ mobileDrawer: get().mobileDrawer === drawer ? 'none' : drawer })
  },

  setActiveSpace(space) {
    set({ activeSpace: space, mobileDrawer: 'none', assistantSheetOpen: false })
  },

  setAssistantName(name) {
    const clean = name.trim().slice(0, 18) || '小海豚'
    saveAssistantNameCache(clean)
    set({ assistantName: clean })
  },

  openAssistantSheet(tab) {
    set((prev) => ({
      assistantSheetOpen: true,
      mobileDrawer: 'none',
      assistantMenuTab: tab ?? prev.assistantMenuTab ?? 'browser',
    }))
  },

  closeAssistantSheet() {
    set({ assistantSheetOpen: false })
  },

  setAssistantMenuTab(tab) {
    set({ assistantMenuTab: tab })
  },

  setLiveBrowser(state) {
    set({ liveBrowser: state })
  },

  setLiveWorkspaceOpen(open, tab) {
    set((prev) => ({
      liveWorkspaceOpen: open,
      ...(open ? { assistantSheetOpen: false } : {}),
      ...(tab ? { liveWorkspaceTab: tab } : {}),
      ...(open && !tab ? { liveWorkspaceTab: prev.liveWorkspaceTab } : {}),
    }))
  },

  toggleLiveWorkspace(tab) {
    set((prev) => {
      if (tab && prev.liveWorkspaceOpen && prev.liveWorkspaceTab !== tab) {
        return { liveWorkspaceTab: tab }
      }
      const nextOpen = !prev.liveWorkspaceOpen
      return {
        liveWorkspaceOpen: nextOpen,
        ...(nextOpen ? { assistantSheetOpen: false } : {}),
        ...(tab ? { liveWorkspaceTab: tab } : {}),
      }
    })
  },

  setLiveWorkspaceTab(tab) {
    set({ liveWorkspaceTab: tab })
  },

  setComposerFocused(focused) {
    set({ composerFocused: focused })
  },

  hydrate(state, meta) {
    const sessions = state.sessions
    const current = get().activeSessionId
    const stillThere = current && sessions.some((s) => s.id === current)
    const syncedName = meta.assistantName?.trim()
    if (syncedName) saveAssistantNameCache(syncedName)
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
      ...(syncedName ? { assistantName: syncedName } : {}),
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
      case 'persona.updated': {
        const p = ev.payload as { target?: string; assistantName?: string }
        if (p?.assistantName?.trim()) {
          saveAssistantNameCache(p.assistantName.trim())
          set({ assistantName: p.assistantName.trim() })
        }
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
      ...(status === 'ok' ? { kickedReason: null } : {}),
      ...(status === 'locked' ? { connected: false, settingsOpen: false, assistantSheetOpen: false } : {}),
    }))
  },

  setConnected(v) {
    set({ connected: v })
  },

  setKickedReason(reason) {
    set({ kickedReason: reason, ...(reason ? { connected: false } : {}) })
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
