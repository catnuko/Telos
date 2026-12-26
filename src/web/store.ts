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
  SpaceSummary,
  Task,
  ToolCallRecord,
  WireState,
} from '../shared/protocol'

export type SettingsSection = 'models' | 'external' | 'mobile' | 'workspace' | 'about'
export type SettingsSubKey = SettingsSection | 'appearance' | 'browser' | 'notifications' | 'resources'
export type CapGroupKey = 'model' | 'agent' | 'tool' | 'external' | 'skill'
export type MemSubKey = 'mem-persona' | 'mem-relations' | 'mem-skills' | 'mem-facts' | 'mem-episodes'
export type MobileDrawer = 'none' | 'sidebar'
export type AuthStatus = 'checking' | 'ok' | 'locked'
export type ActiveSpace = 'chat' | 'goals' | 'spaces' | 'automations' | 'capabilities' | 'memory' | 'settings'
export type LiveWorkspaceTab = 'browser' | 'terminal'
export type AssistantMenuTab = 'activities' | 'approvals' | 'browser' | 'memory'

export interface Toast {
  id: string
  level: 'info' | 'warn' | 'error'
  text: string
  at: number
}

export interface DraftInjection {
  text: string
  autoSend?: boolean
  seq: number
}

export const MAIN_CHAT_APPEARANCE = {
  sizeKey: 'telos.mainChat.fontSize',
  avatarKey: 'telos.mainChat.avatarDiameter',
  defaultFontSize: 16,
  minFontSize: 13,
  maxFontSize: 25,
  defaultAvatarDiameter: 62,
  minAvatarDiameter: 36,
  maxAvatarDiameter: 110,
} as const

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

function loadNumberPref(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = Number(localStorage.getItem(key))
    if (Number.isFinite(raw) && raw >= min && raw <= max) return raw
  } catch {
    // ignore
  }
  return fallback
}

function saveNumberPref(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    // ignore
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
  spaces: Record<string, SpaceSummary>
  activeSpaceAppId: string | null
  refreshingSpaceIds: Record<string, boolean>
  spaceDataRevision: number
  unreadBySession: Record<string, number>
  activeSessionId: string | null
  hydrated: boolean
  toasts: Toast[]
  settingsOpen: boolean
  settingsSection: SettingsSection
  settingsSubKey: SettingsSubKey | null
  settingsReturnSpace: ActiveSpace | null
  pendingAddProtocol: ModelProtocol | null
  settings: SettingsState | null
  mobileDrawer: MobileDrawer
  sidebarCollapsed: boolean
  activeSpace: ActiveSpace
  selectedGoalId: string | null
  goalReturnSpace: ActiveSpace | null
  capGroup: CapGroupKey | null
  memSub: MemSubKey | null
  assistantName: string
  avatarUpdatedAt: number | null
  assistantSheetOpen: boolean
  assistantMenuTab: AssistantMenuTab
  liveBrowser: LiveBrowserState | null
  liveWorkspaceOpen: boolean
  liveWorkspaceTab: LiveWorkspaceTab
  composerFocused: boolean
  mainChatFontSize: number
  mainChatAvatarDiameter: number
  draftInjection: DraftInjection | null
  inspectingResourceId: string | null
  hydrate(state: WireState, meta: DaemonMeta): void
  apply(ev: HarnessEvent): void
  setAuth(status: AuthStatus, required?: boolean): void
  setConnected(v: boolean): void
  setKickedReason(reason: string | null): void
  setActive(id: string): void
  markSessionRead(id: string): void
  dismissToast(id: string): void
  notify(level: Toast['level'], text: string): void
  setSettingsOpen(v: boolean): void
  openSettings(section?: SettingsSubKey, addProtocol?: ModelProtocol): void
  closeSettingsSub(): void
  clearPendingAddProtocol(): void
  setSettings(s: SettingsState | null): void
  setMobileDrawer(drawer: MobileDrawer): void
  toggleMobileDrawer(drawer: Exclude<MobileDrawer, 'none'>): void
  toggleSidebarCollapsed(): void
  setActiveSpace(space: ActiveSpace): void
  openSpaceApp(spaceId: string | null): void
  setSpaceRefreshing(spaceId: string, refreshing: boolean): void
  bumpSpaceDataRevision(): void
  upsertSpaceLocal(space: SpaceSummary): void
  removeSpaceLocal(spaceId: string): void
  openGoalDetail(goalId: string | null): void
  setCapGroup(group: CapGroupKey | null): void
  setMemSub(sub: MemSubKey | null): void
  popMobileNav(): boolean
  setAssistantName(name: string): void
  setAvatarUpdatedAt(ts: number | null): void
  openAssistantSheet(tab?: AssistantMenuTab): void
  closeAssistantSheet(): void
  setAssistantMenuTab(tab: AssistantMenuTab): void
  setLiveBrowser(state: LiveBrowserState): void
  setLiveWorkspaceOpen(open: boolean, tab?: LiveWorkspaceTab): void
  toggleLiveWorkspace(tab?: LiveWorkspaceTab): void
  setLiveWorkspaceTab(tab: LiveWorkspaceTab): void
  setComposerFocused(focused: boolean): void
  setMainChatFontSize(size: number): void
  setMainChatAvatarDiameter(diameter: number): void
  injectChatDraft(text: string, opts?: { sessionId?: string; autoSend?: boolean }): void
  clearDraftInjection(): void
  setInspectingResourceId(id: string | null): void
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
  spaces: {},
  activeSpaceAppId: null,
  refreshingSpaceIds: {},
  spaceDataRevision: 0,
  unreadBySession: {},
  activeSessionId: null,
  hydrated: false,
  toasts: [],
  settingsOpen: false,
  settingsSection: 'models',
  settingsSubKey: null,
  settingsReturnSpace: null,
  pendingAddProtocol: null,
  settings: null,
  mobileDrawer: 'none',
  sidebarCollapsed: false,
  activeSpace: 'chat',
  selectedGoalId: null,
  goalReturnSpace: null,
  capGroup: null,
  memSub: null,
  assistantName: loadAssistantName(),
  avatarUpdatedAt: null,
  assistantSheetOpen: false,
  assistantMenuTab: 'activities',
  liveBrowser: null,
  liveWorkspaceOpen: false,
  liveWorkspaceTab: 'browser',
  composerFocused: false,
  mainChatFontSize: loadNumberPref(
    MAIN_CHAT_APPEARANCE.sizeKey,
    MAIN_CHAT_APPEARANCE.defaultFontSize,
    MAIN_CHAT_APPEARANCE.minFontSize,
    MAIN_CHAT_APPEARANCE.maxFontSize,
  ),
  mainChatAvatarDiameter: loadNumberPref(
    MAIN_CHAT_APPEARANCE.avatarKey,
    MAIN_CHAT_APPEARANCE.defaultAvatarDiameter,
    MAIN_CHAT_APPEARANCE.minAvatarDiameter,
    MAIN_CHAT_APPEARANCE.maxAvatarDiameter,
  ),
  draftInjection: null,
  inspectingResourceId: null,

  setSettingsOpen(v) {
    if (v) {
      set({ activeSpace: 'settings', settingsOpen: false, assistantSheetOpen: false, mobileDrawer: 'none' })
    } else {
      set({ settingsOpen: false, pendingAddProtocol: null })
    }
  },

  openSettings(section, addProtocol) {
    const cur = get().activeSpace
    const targetSub: SettingsSubKey = section ?? 'models'
    const isCoreSection =
      targetSub === 'models' ||
      targetSub === 'external' ||
      targetSub === 'mobile' ||
      targetSub === 'workspace' ||
      targetSub === 'about'
    set({
      activeSpace: 'settings',
      settingsSubKey: targetSub,
      settingsReturnSpace: cur !== 'settings' ? cur : get().settingsReturnSpace,
      settingsOpen: false,
      assistantSheetOpen: false,
      mobileDrawer: 'none',
      selectedGoalId: null,
      goalReturnSpace: null,
      ...(isCoreSection ? { settingsSection: targetSub } : {}),
      pendingAddProtocol: addProtocol ?? null,
    })
  },

  closeSettingsSub() {
    const ret = get().settingsReturnSpace
    set({
      settingsSubKey: null,
      settingsReturnSpace: null,
      pendingAddProtocol: null,
      ...(ret ? { activeSpace: ret } : {}),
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

  toggleSidebarCollapsed() {
    set((prev) => ({ sidebarCollapsed: !prev.sidebarCollapsed }))
  },

  setActiveSpace(space) {
    set((prev) => {
      const nextUnread = { ...prev.unreadBySession }
      if (space === 'chat' && prev.activeSessionId && nextUnread[prev.activeSessionId]) {
        delete nextUnread[prev.activeSessionId]
      }
      return {
        activeSpace: space,
        ...(space !== 'spaces' ? { activeSpaceAppId: null } : {}),
        selectedGoalId: null,
        goalReturnSpace: null,
        settingsSubKey: null,
        settingsReturnSpace: null,
        capGroup: null,
        memSub: null,
        settingsOpen: false,
        mobileDrawer: 'none',
        assistantSheetOpen: false,
        unreadBySession: nextUnread,
      }
    })
  },

  openSpaceApp(spaceId) {
    if (spaceId) {
      set({
        activeSpace: 'spaces',
        activeSpaceAppId: spaceId,
        selectedGoalId: null,
        goalReturnSpace: null,
        settingsSubKey: null,
        settingsReturnSpace: null,
        mobileDrawer: 'none',
        assistantSheetOpen: false,
      })
    } else {
      set({ activeSpaceAppId: null })
    }
  },

  setSpaceRefreshing(spaceId, refreshing) {
    set((prev) => {
      const next = { ...prev.refreshingSpaceIds }
      if (refreshing) next[spaceId] = true
      else delete next[spaceId]
      return { refreshingSpaceIds: next }
    })
  },

  bumpSpaceDataRevision() {
    set((prev) => ({ spaceDataRevision: prev.spaceDataRevision + 1 }))
  },

  upsertSpaceLocal(space) {
    set((prev) => ({
      spaces: { ...prev.spaces, [space.id]: space },
      spaceDataRevision: prev.spaceDataRevision + 1,
    }))
  },

  removeSpaceLocal(spaceId) {
    set((prev) => {
      const next = { ...prev.spaces }
      delete next[spaceId]
      return {
        spaces: next,
        ...(prev.activeSpaceAppId === spaceId ? { activeSpaceAppId: null } : {}),
      }
    })
  },

  openGoalDetail(goalId) {
    if (goalId) {
      const cur = get().activeSpace
      set({
        activeSpace: 'goals',
        selectedGoalId: goalId,
        goalReturnSpace: cur !== 'goals' && cur !== 'automations' ? cur : get().goalReturnSpace,
        settingsSubKey: null,
        settingsReturnSpace: null,
        mobileDrawer: 'none',
        assistantSheetOpen: false,
      })
    } else {
      const ret = get().goalReturnSpace
      set({
        selectedGoalId: null,
        goalReturnSpace: null,
        ...(ret ? { activeSpace: ret } : {}),
      })
    }
  },

  setCapGroup(group) {
    set({ capGroup: group })
  },

  setMemSub(sub) {
    set({ memSub: sub })
  },

  popMobileNav() {
    const st = get()
    if (st.inspectingResourceId) {
      set({ inspectingResourceId: null })
      return true
    }
    if (st.liveWorkspaceOpen) {
      set({ liveWorkspaceOpen: false, assistantSheetOpen: true, assistantMenuTab: 'browser' })
      return true
    }
    if (st.assistantSheetOpen) {
      set({ assistantSheetOpen: false })
      return true
    }
    if (st.mobileDrawer !== 'none') {
      set({ mobileDrawer: 'none' })
      return true
    }
    if (st.activeSpace === 'spaces' && st.activeSpaceAppId) {
      set({ activeSpaceAppId: null })
      return true
    }
    if (st.settingsSubKey) {
      st.closeSettingsSub()
      return true
    }
    if (st.selectedGoalId) {
      st.openGoalDetail(null)
      return true
    }
    if (st.activeSpace === 'capabilities' && st.capGroup) {
      set({ capGroup: null })
      return true
    }
    if (st.activeSpace === 'memory' && st.memSub) {
      set({ memSub: null })
      return true
    }
    return false
  },

  setAssistantName(name) {
    const clean = name.trim().slice(0, 18) || '小海豚'
    saveAssistantNameCache(clean)
    set({ assistantName: clean })
  },

  setAvatarUpdatedAt(ts) {
    set({ avatarUpdatedAt: ts })
  },

  openAssistantSheet(tab) {
    set((prev) => ({
      assistantSheetOpen: true,
      mobileDrawer: 'none',
      assistantMenuTab: tab ?? prev.assistantMenuTab ?? 'activities',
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

  setMainChatFontSize(size) {
    const clamped = Math.min(MAIN_CHAT_APPEARANCE.maxFontSize, Math.max(MAIN_CHAT_APPEARANCE.minFontSize, Math.round(size)))
    saveNumberPref(MAIN_CHAT_APPEARANCE.sizeKey, clamped)
    set({ mainChatFontSize: clamped })
  },

  setMainChatAvatarDiameter(diameter) {
    const clamped = Math.min(
      MAIN_CHAT_APPEARANCE.maxAvatarDiameter,
      Math.max(MAIN_CHAT_APPEARANCE.minAvatarDiameter, Math.round(diameter)),
    )
    saveNumberPref(MAIN_CHAT_APPEARANCE.avatarKey, clamped)
    set({ mainChatAvatarDiameter: clamped })
  },

  injectChatDraft(text, opts) {
    const st = get()
    const { mainSession } = splitMainAndSideSessions(st.sessions)
    const targetSessionId = opts?.sessionId ?? mainSession?.id ?? st.activeSessionId
    const nextUnread = { ...st.unreadBySession }
    if (targetSessionId) delete nextUnread[targetSessionId]
    set({
      activeSpace: 'chat',
      activeSpaceAppId: null,
      ...(targetSessionId ? { activeSessionId: targetSessionId } : {}),
      selectedGoalId: null,
      goalReturnSpace: null,
      settingsSubKey: null,
      settingsReturnSpace: null,
      mobileDrawer: 'none',
      assistantSheetOpen: false,
      unreadBySession: nextUnread,
      draftInjection: {
        text,
        autoSend: opts?.autoSend,
        seq: Date.now(),
      },
    })
  },

  clearDraftInjection() {
    set({ draftInjection: null })
  },

  setInspectingResourceId(id) {
    set({ inspectingResourceId: id })
  },

  hydrate(state, meta) {
    const sessions = state.sessions
    const current = get().activeSessionId
    const stillThere = current && sessions.some((s) => s.id === current)
    const oldest = [...sessions].sort((a, b) => a.createdAt - b.createdAt)[0]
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
      spaces: keyBy(state.spaces ?? [], (sp) => sp.id),
      activeSessionId: stillThere ? current : (oldest?.id ?? sessions[0]?.id ?? null),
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
        const oldest = [...sessions].sort((a, b) => a.createdAt - b.createdAt)[0]
        const drop = <T extends { sessionId?: string | null }>(rows: Record<string, T>) => {
          const next: Record<string, T> = {}
          for (const [key, row] of Object.entries(rows)) if (row.sessionId !== id) next[key] = row
          return next
        }
        const nextUnread = { ...s.unreadBySession }
        delete nextUnread[id]
        set({
          sessions,
          messages: drop(s.messages),
          tools: drop(s.tools),
          tasks: drop(s.tasks),
          runs: drop(s.runs),
          approvals: drop(s.approvals),
          unreadBySession: nextUnread,
          activeSessionId: s.activeSessionId === id ? (oldest?.id ?? sessions[0]?.id ?? null) : s.activeSessionId,
        })
        break
      }
      case 'notifications.read': {
        const p = ev.payload as { sessionId?: string }
        if (p?.sessionId && s.unreadBySession[p.sessionId]) {
          const nextUnread = { ...s.unreadBySession }
          delete nextUnread[p.sessionId]
          set({ unreadBySession: nextUnread })
        }
        break
      }
      case 'message.upsert': {
        const message = ev.payload as Message
        const existed = Boolean(s.messages[message.id])
        const isVisibleSession = s.activeSpace === 'chat' && s.activeSessionId === message.sessionId
        let nextUnread = s.unreadBySession
        if (
          !existed &&
          message.role === 'assistant' &&
          !message.intermediate &&
          message.text.trim().length > 0 &&
          !isVisibleSession
        ) {
          nextUnread = {
            ...s.unreadBySession,
            [message.sessionId]: (s.unreadBySession[message.sessionId] ?? 0) + 1,
          }
        }
        set({
          messages: { ...s.messages, [message.id]: message },
          unreadBySession: nextUnread,
        })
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
      case 'task.removed': {
        const { id } = ev.payload as { id: string }
        const next = { ...s.tasks }
        delete next[id]
        set({ tasks: next })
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
      case 'space.upsert': {
        const space = ev.payload as SpaceSummary
        set({
          spaces: { ...s.spaces, [space.id]: space },
          spaceDataRevision: s.spaceDataRevision + 1,
        })
        break
      }
      case 'space.removed': {
        const { id } = ev.payload as { id: string }
        const next = { ...s.spaces }
        delete next[id]
        set({
          spaces: next,
          ...(s.activeSpaceAppId === id ? { activeSpaceAppId: null } : {}),
        })
        break
      }
      case 'persona.updated': {
        const p = ev.payload as { target?: string; assistantName?: string; avatarUpdatedAt?: number | null }
        const updates: Partial<State> = {}
        if (p?.assistantName?.trim()) {
          saveAssistantNameCache(p.assistantName.trim())
          updates.assistantName = p.assistantName.trim()
        }
        if (p && 'avatarUpdatedAt' in p) {
          updates.avatarUpdatedAt = p.avatarUpdatedAt ?? null
        }
        if (Object.keys(updates).length > 0) set(updates)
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
    set((prev) => {
      const nextUnread = { ...prev.unreadBySession }
      delete nextUnread[id]
      return {
        activeSessionId: id,
        activeSpace: 'chat',
        activeSpaceAppId: null,
        selectedGoalId: null,
        goalReturnSpace: null,
        settingsSubKey: null,
        settingsReturnSpace: null,
        mobileDrawer: 'none',
        unreadBySession: nextUnread,
      }
    })
  },

  markSessionRead(id) {
    set((prev) => {
      if (!prev.unreadBySession[id]) return {}
      const next = { ...prev.unreadBySession }
      delete next[id]
      return { unreadBySession: next }
    })
  },

  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) })
  },

  notify(level, text) {
    const toast: Toast = { id: `toast-local-${Date.now()}`, level, text, at: Date.now() }
    set({ toasts: [...get().toasts.slice(-2), toast] })
  },
}))

/** 最早创建的会话作为常驻「主聊天」，其余会话作为「旁聊」。 */
export function splitMainAndSideSessions(sessions: Session[]): {
  mainSession: Session | null
  sideSessions: Session[]
} {
  if (sessions.length === 0) return { mainSession: null, sideSessions: [] }
  const byOldest = [...sessions].sort((a, b) => a.createdAt - b.createdAt)
  const mainSession = byOldest[0] ?? null
  const sideSessions = sessions
    .filter((s) => s.id !== mainSession?.id)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return { mainSession, sideSessions }
}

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
  const rank: Record<Task['phase'], number> = {
    blocked: 0,
    running: 1,
    pending: 2,
    completed: 3,
    cancelled: 4,
  }
  return Object.values(tasks).sort((a, b) => rank[a.phase] - rank[b.phase] || b.updatedAt - a.updatedAt)
}

export function resourceList(resources: Record<string, Resource>): Resource[] {
  return Object.values(resources).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
}

export function scheduleList(schedules: Record<string, Schedule>): Schedule[] {
  return Object.values(schedules).sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.updatedAt - a.updatedAt)
}

export function spaceList(spaces: Record<string, SpaceSummary>): SpaceSummary[] {
  return Object.values(spaces).sort((a, b) => b.updatedAt - a.updatedAt)
}
