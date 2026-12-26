import Foundation
import Observation
import UIKit

enum MainTab: String, CaseIterable, Identifiable {
    case chat
    case goals
    case spaces
    case settings

    var id: String { rawValue }
}

struct PendingAttachmentDraft: Identifiable, Equatable {
    let id = UUID().uuidString
    let name: String
    let mimeType: String
    let data: Data
    let previewImage: UIImage?
}

@Observable
@MainActor
final class TelosStore {
    // MARK: - Navigation & Connection State

    var selectedTab: MainTab = .chat
    var isPaired: Bool = false
    var isConnecting: Bool = false
    var wsConnected: Bool = false
    var authLocked: Bool = false
    var authLockMessage: String?

    var activeOrigin: String = ""
    var activeRoute: TelosRoute?
    var savedRoutes: [TelosRoute] = []
    var savedNodeId: String = ""

    // MARK: - Synchronized Domain State

    var meta: DaemonMeta?
    var assistantName: String = "小海豚"
    var sessions: [TelosSession] = []
    var activeSessionId: String?
    var messagesById: [String: TelosMessage] = [:]
    var toolsById: [String: ToolCallRecord] = [:]
    var tasksById: [String: TelosTask] = [:]
    var resourcesById: [String: TelosResource] = [:]
    var runsById: [String: TelosRun] = [:]
    var approvalsById: [String: TelosApproval] = [:]
    var schedulesById: [String: TelosSchedule] = [:]
    var spacesById: [String: TelosSpaceSummary] = [:]
    var activeSpaceIdToOpen: String? = nil
    var spaceDataRevision: Int = 0
    var refreshingSpaceIds: Set<String> = []

    // MARK: - Auxiliary Panels State

    var settings: SettingsState?
    var persona: PersonaSnapshot?
    var connectedDevices: [ConnectedClientView] = []
    var liveBrowser: LiveBrowserState?
    var showLiveBrowserSheet: Bool = false
    var showSessionDrawer: Bool = false
    var showAssistantProfileSheet: Bool = false
    var assistantProfileInitialTab: String = "activities"
    var customAvatarImage: UIImage?
    var companionCelebrating: Bool = false
    var inspectingResourceFromChat: TelosResource?
    var draftInjectionText: String?
    var toast: ToastBanner?

    // MARK: - Standalone On-Device Engine & Private Runtime Handles

    let standalone = LocalStandaloneEngine()
    private let defaults = UserDefaults.standard
    private let netWatchdog = NetworkWatchdog()
    private var wsSession: URLSession?
    private var wsTask: URLSessionWebSocketTask?
    private var pingTimerTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    @ObservationIgnored private var pendingDeltas: [String: String] = [:]
    @ObservationIgnored private var streamRefresh: Task<Void, Never>?
    private var cacheSaveTask: Task<Void, Never>?
    private var celebrateTask: Task<Void, Never>?
    private var wsGeneration: Int = 0
    private var latestEventSeq = 0
    private var retryAttempt: Int = 0
    private var isShuttingDownWS: Bool = false

    private static let kSavedOrigin = "telos_server_url"
    private static let kSavedRoutes = "telos_routes_json"
    private static let kSavedNodeId = "telos_node_id"
    private static let kAutoConnect = "telos_autoconnect"
    private static let kAssistantName = "telos_assistant_name_native"
    private static let kAvatarUpdatedAt = "telos_avatar_updated_at"

    init() {
        if let envTab = ProcessInfo.processInfo.environment["TELOS_INITIAL_TAB"],
           let parsedTab = MainTab(rawValue: envTab) {
            selectedTab = parsedTab
        }
        standalone.onMessageStream = { [weak self] firstChunk in
            guard let self, !self.isPaired else { return }
            if firstChunk {
                self.messagesById = self.standalone.messagesById
            } else {
                self.scheduleStreamRefresh()
            }
        }
        standalone.onStateChanged = { [weak self] in
            guard let self, !self.isPaired else { return }
            let pending = Set(self.pendingApprovals.map(\.id))
            let running = self.runsById.values.filter { $0.status == "running" && $0.agent == "dispatcher" }
            self.syncFromStandalone()
            let n = TelosNotices.shared
            for run in running where self.runsById[run.id]?.status == "completed" {
                if let msg = self.messagesById.values.filter({ $0.runId == run.id && $0.intermediate != true && !$0.text.isEmpty }).max(by: { $0.seq < $1.seq }) {
                    n.standaloneEvent(session: msg.sessionId, message: msg.id)
                }
                n.recompute()
            }
            if pending != Set(self.pendingApprovals.map(\.id)) {
                for a in self.pendingApprovals where !pending.contains(a.id) {
                    n.standaloneEvent(session: a.sessionId, message: nil, approval: a.id)
                }
                n.updateBadge()
            }
        }
        standalone.onToast = { [weak self] level, text in
            self?.showToast(level: level, text: text)
        }
        standalone.onCelebrate = { [weak self] in
            self?.celebrateCompanion(haptic: false)
        }

        loadPersistedConnectionPrefs()
        if isPaired {
            hydrateFromDiskCache()
        } else {
            syncFromStandalone()
        }

        netWatchdog.onNetworkChanged = { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.isPaired else { return }
                await self.reprobeAndSwitchIfBetter(forceReconnect: !self.wsConnected)
            }
        }
        netWatchdog.start()

        if isPaired {
            Task { await bootstrapConnection() }
        }
    }

    // Keep one timer per burst. A continuous stream must still draw at regular intervals.
    private func scheduleStreamRefresh() {
        guard streamRefresh == nil else { return }
        streamRefresh = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.streamRefresh = nil
            if self.isPaired {
                self.flushDeltas()
            } else {
                self.messagesById = self.standalone.messagesById
            }
        }
    }

    private func flushDeltas() {
        guard !pendingDeltas.isEmpty else { return }
        for (id, text) in pendingDeltas {
            messagesById[id]?.text.append(text)
        }
        pendingDeltas.removeAll(keepingCapacity: true)
    }

    func syncFromStandalone() {
        let localName = StandalonePersonaDisk.getAssistantName()
        if !localName.isEmpty {
            assistantName = localName
        }
        sessions = standalone.sessions
        messagesById = standalone.messagesById
        toolsById = standalone.toolsById
        tasksById = standalone.tasksById
        resourcesById = standalone.resourcesById
        runsById = standalone.runsById
        approvalsById = standalone.approvalsById
        schedulesById = standalone.schedulesById
        spacesById = standalone.spacesById
        activeSessionId = standalone.activeSessionId ?? standalone.sessions.first?.id
        settings = standalone.buildSettingsState()
        let avTs = defaults.double(forKey: Self.kAvatarUpdatedAt)
        persona = StandalonePersonaDisk.snapshot(avatarUpdatedAt: avTs > 0 ? avTs : nil)
        meta = standalone.buildMeta(assistantName: assistantName)
    }

    // MARK: - Computed Projections

    var api: TelosAPIClient? {
        guard isPaired, !activeOrigin.isEmpty else { return nil }
        return TelosAPIClient(origin: activeOrigin)
    }

    var mainSession: TelosSession? {
        sessions.min(by: { $0.createdAt < $1.createdAt })
    }

    var sideSessions: [TelosSession] {
        guard let mainId = mainSession?.id else { return [] }
        return sessions
            .filter { $0.id != mainId }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    var activeSession: TelosSession? {
        if let activeSessionId, let hit = sessions.first(where: { $0.id == activeSessionId }) {
            return hit
        }
        return mainSession ?? sessions.first
    }

    var activeMessages: [TelosMessage] {
        guard let sid = activeSession?.id else { return [] }
        return messagesById.values
            .filter { $0.sessionId == sid }
            .sorted { $0.seq < $1.seq }
    }

    var activeTools: [ToolCallRecord] {
        guard let sid = activeSession?.id else { return [] }
        return toolsById.values
            .filter { $0.sessionId == sid }
            .sorted { $0.seq < $1.seq }
    }

    func tools(forRunId runId: String?) -> [ToolCallRecord] {
        guard let runId else { return [] }
        return toolsById.values
            .filter { $0.runId == runId }
            .sorted { $0.seq < $1.seq }
    }

    private func isForegroundChatTool(_ tool: ToolCallRecord) -> Bool {
        // space_update_data 仅静默刷新空间数据与已绑定卡片摘要，绝不在聊天流重复生成小卡片
        if tool.name == "space_update_data" { return false }
        if let run = runsById[tool.runId] {
            if run.agent != "dispatcher" { return false }
            if run.scheduleId != nil { return false }
        }
        return true
    }

    private static func deduplicateSpaceCards(_ list: [ToolCallRecord]) -> [ToolCallRecord] {
        var latestCallIdBySpaceId: [String: String] = [:]
        for tool in list {
            if tool.ui?.kind == "space_card", let spId = tool.ui?.space?.id, !spId.isEmpty {
                latestCallIdBySpaceId[spId] = tool.callId
            }
        }
        return list.filter { tool in
            if tool.ui?.kind == "space_card", let spId = tool.ui?.space?.id, !spId.isEmpty {
                return latestCallIdBySpaceId[spId] == tool.callId
            }
            return true
        }
    }

    struct ChatTimeline {
        let last: TelosMessage?
        let visible: [TelosMessage]
        let toolsByMessage: [String: [ToolCallRecord]]
        let pendingTools: [ToolCallRecord]
    }

    // Index the sorted session once. A user interjection separates two replies in
    // the same run, but only the last non-intermediate reply owns the run's cards.
    func chatTimeline(runningID: String?) -> ChatTimeline {
        let messages = activeMessages
        var lastAssistant: [String: String] = [:]
        var lastReply: [String: TelosMessage] = [:]
        var superseded = Set<String>()
        var lastUserSeq = Int.min
        for msg in messages {
            if msg.role == "user" { lastUserSeq = msg.seq }
            guard msg.role == "assistant", let run = msg.runId else { continue }
            lastAssistant[run] = msg.id
            if msg.intermediate != true {
                if let previous = lastReply[run], previous.seq > lastUserSeq, previous.seq < msg.seq {
                    superseded.insert(previous.id)
                }
                lastReply[run] = msg
            }
        }

        var attached: [String: [ToolCallRecord]] = [:]
        var pending: [ToolCallRecord] = []
        let cards = activeTools.filter {
            ($0.ui != nil || ($0.name == "resource_create" && $0.status == "denied")) && isForegroundChatTool($0)
        }
        for (run, tools) in Dictionary(grouping: cards, by: \.runId) {
            let unique = Self.deduplicateSpaceCards(tools)
            if let id = lastReply[run]?.id ?? lastAssistant[run] {
                attached[id] = unique.filter { $0.ui != nil }
            }
            if run == runningID && lastReply[run] == nil { pending = unique }
        }
        let visible = messages.filter { msg in
            if msg.role == "user" || attached[msg.id]?.isEmpty == false { return true }
            guard msg.intermediate != true, !superseded.contains(msg.id) else { return false }
            return msg.attachments?.isEmpty == false || msg.text.contains { !$0.isWhitespace }
        }
        return ChatTimeline(last: messages.last, visible: visible, toolsByMessage: attached, pendingTools: pending)
    }

    var activeRunningRun: TelosRun? {
        guard let sid = activeSession?.id else { return nil }
        return runsById.values
            .filter { $0.sessionId == sid && $0.status == "running" && $0.agent == "dispatcher" && $0.scheduleId == nil }
            .sorted { $0.startedAt > $1.startedAt }
            .first
    }

    struct AvatarActivitySummary: Equatable {
        let icon: String
        let text: String
        let opensBrowser: Bool
    }

    /// Muse 风格名字黑色胶囊内实时展开的操作提示（空闲时为 nil）
    var activeActivitySummary: AvatarActivitySummary? {
        if !activeSessionPendingApprovals.isEmpty {
            return AvatarActivitySummary(icon: "hand.raised.fill", text: "等待你确认", opensBrowser: false)
        }
        if liveBrowser?.active == true && liveBrowser?.controlMode == "user" {
            return AvatarActivitySummary(icon: "safari.fill", text: "等待你操作浏览器", opensBrowser: true)
        }
        guard let run = activeRunningRun else { return nil }

        let runToolsList = tools(forRunId: run.id)
        if let activeTool = runToolsList.last(where: { $0.status == "running" }) {
            return Self.summaryForTool(activeTool)
        }

        let hasFinalReplyStreaming = messagesById.values.contains {
            $0.runId == run.id
                && $0.role == "assistant"
                && $0.intermediate != true
                && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        if hasFinalReplyStreaming {
            return AvatarActivitySummary(icon: "text.bubble.fill", text: "正在回复", opensBrowser: false)
        }
        if let recentTool = runToolsList.last {
            let mapped = Self.summaryForTool(recentTool)
            if mapped.opensBrowser {
                return AvatarActivitySummary(icon: "safari", text: "正在查看浏览器", opensBrowser: true)
            }
            return AvatarActivitySummary(icon: "sparkles", text: "正在整理结果", opensBrowser: false)
        }
        return AvatarActivitySummary(icon: "sparkles", text: "正在工作", opensBrowser: false)
    }

    private static func summaryForTool(_ tool: ToolCallRecord) -> AvatarActivitySummary {
        switch tool.name {
        case "browser_open":
            return AvatarActivitySummary(icon: "globe", text: "正在查看浏览器", opensBrowser: true)
        case "browser_act", "browser_screenshot":
            if case .object(let dict) = tool.args,
               case .string(let act) = dict["action"] {
                if act == "read" || act == "snapshot" {
                    return AvatarActivitySummary(icon: "safari", text: "正在查看浏览器", opensBrowser: true)
                }
                if act == "fill" || act == "type" {
                    return AvatarActivitySummary(icon: "character.cursor.ibeam", text: "正在填写网页", opensBrowser: true)
                }
            }
            return AvatarActivitySummary(icon: "safari", text: "正在操作浏览器", opensBrowser: true)
        case "browser_close":
            return AvatarActivitySummary(icon: "safari", text: "正在关闭浏览器", opensBrowser: false)
        case "send_image":
            return AvatarActivitySummary(icon: "photo", text: "正在准备图片", opensBrowser: false)
        case "web_fetch":
            return AvatarActivitySummary(icon: "doc.text.magnifyingglass", text: "正在读取文章", opensBrowser: false)
        case "fs_read", "fs_list":
            return AvatarActivitySummary(icon: "folder", text: "正在查阅文件", opensBrowser: false)
        case "fs_write":
            return AvatarActivitySummary(icon: "pencil.line", text: "正在编写文件", opensBrowser: false)
        case "bash":
            return AvatarActivitySummary(icon: "terminal", text: "正在执行命令", opensBrowser: false)
        case "memory_read", "memory_write", "memory_search", "persona_read", "persona_write":
            return AvatarActivitySummary(icon: "brain.head.profile", text: "正在整理记忆", opensBrowser: false)
        case "space_upsert", "space_update_data", "space_read", "space_list", "space_rollback", "space_delete":
            return AvatarActivitySummary(icon: "square.grid.2x2", text: "正在构建空间", opensBrowser: false)
        case "side_chat_create", "side_chat_list":
            return AvatarActivitySummary(icon: "bubble.left.and.bubble.right.fill", text: "正在创建旁聊", opensBrowser: false)
        case "mcp_call", "mcp_list_tools":
            return AvatarActivitySummary(icon: "powerplug", text: "正在调用连接器", opensBrowser: false)
        case "spawn_subagents":
            return AvatarActivitySummary(icon: "person.2.wave.2", text: "正在并行处理", opensBrowser: false)
        case "resource_create", "resource_update", "resource_read", "resource_list", "resource_delete":
            return AvatarActivitySummary(icon: "cube.box", text: "正在调配资源", opensBrowser: false)
        case "schedule_create", "schedule_update", "schedule_list", "schedule_delete":
            return AvatarActivitySummary(icon: "clock", text: "正在安排定时", opensBrowser: false)
        case "task_create", "task_update", "task_list":
            return AvatarActivitySummary(icon: "checklist", text: "正在跟进事务", opensBrowser: false)
        default:
            return AvatarActivitySummary(icon: "sparkles", text: "正在工作", opensBrowser: false)
        }
    }

    var pendingApprovals: [TelosApproval] {
        approvalsById.values
            .filter { $0.status == "pending" }
            .sorted { $0.seq < $1.seq }
    }

    var activeSessionPendingApprovals: [TelosApproval] {
        guard let sid = activeSession?.id else { return [] }
        return pendingApprovals.filter { $0.sessionId == sid }
    }

    var orderedTasks: [TelosTask] {
        tasksById.values.sorted {
            if $0.phaseRank != $1.phaseRank { return $0.phaseRank < $1.phaseRank }
            return $0.updatedAt > $1.updatedAt
        }
    }

    var orderedSpaces: [TelosSpaceSummary] {
        spacesById.values.sorted { $0.updatedAt > $1.updatedAt }
    }

    var orderedSchedules: [TelosSchedule] {
        schedulesById.values.sorted {
            if $0.enabled != $1.enabled { return $0.enabled && !$1.enabled }
            return $0.updatedAt > $1.updatedAt
        }
    }

    var orderedResources: [TelosResource] {
        resourcesById.values.sorted {
            if $0.online != $1.online { return $0.online && !$1.online }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }

    var goalsBadgeCount: Int {
        let runningOrBlocked = tasksById.values.filter { $0.phase == "running" || $0.phase == "blocked" }.count
        return pendingApprovals.count + runningOrBlocked
    }

    var companionMood: CompanionMood {
        if let run = activeRunningRun {
            let hasReplyText = messagesById.values.contains {
                $0.runId == run.id
                    && $0.role == "assistant"
                    && $0.intermediate != true
                    && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
            return hasReplyText ? .talking : .thinking
        }
        if companionCelebrating {
            return .happy
        }
        if isPaired && !wsConnected {
            return .sleeping
        }
        return .idle
    }

    func celebrateCompanion(haptic: Bool = true) {
        if haptic {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
        companionCelebrating = true
        celebrateTask?.cancel()
        celebrateTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(5.0))
            guard let self, !Task.isCancelled else { return }
            self.companionCelebrating = false
        }
    }

    // MARK: - Persistence & Instant Cache

    private func loadPersistedConnectionPrefs() {
        if let savedName = defaults.string(forKey: Self.kAssistantName), !savedName.isEmpty {
            assistantName = savedName
        }
        loadCachedCustomAvatar()
        savedNodeId = defaults.string(forKey: Self.kSavedNodeId) ?? ""
        let rawOrigin = defaults.string(forKey: Self.kSavedOrigin) ?? ""
        if let routesText = defaults.string(forKey: Self.kSavedRoutes),
           let data = routesText.data(using: .utf8),
           let decoded = try? JSONDecoder().decode([TelosRoute].self, from: data),
           !decoded.isEmpty {
            savedRoutes = decoded
        } else if let u = TelosURLPolicy.parse(rawOrigin) {
            let clean = TelosURLPolicy.cleanOriginString(u)
            let meta = TelosURLPolicy.classifyOrigin(u)
            savedRoutes = [TelosRoute(kind: meta.kind, label: meta.label, url: clean, priority: meta.priority)]
        }

        if let u = TelosURLPolicy.parse(rawOrigin) {
            let clean = TelosURLPolicy.cleanOriginString(u)
            activeOrigin = clean
            activeRoute = savedRoutes.first(where: { $0.url == clean })
                ?? {
                    let m = TelosURLPolicy.classifyOrigin(u)
                    return TelosRoute(kind: m.kind, label: m.label, url: clean, priority: m.priority)
                }()
        }

        let autoFlag = defaults.bool(forKey: Self.kAutoConnect)
        isPaired = autoFlag && (!activeOrigin.isEmpty || !savedRoutes.isEmpty)
    }

    private func saveConnectionPrefs() {
        defaults.set(activeOrigin, forKey: Self.kSavedOrigin)
        defaults.set(savedNodeId, forKey: Self.kSavedNodeId)
        defaults.set(isPaired, forKey: Self.kAutoConnect)
        if !savedRoutes.isEmpty,
           let data = try? JSONEncoder().encode(savedRoutes),
           let text = String(data: data, encoding: .utf8) {
            defaults.set(text, forKey: Self.kSavedRoutes)
        }
    }

    private func hydrateFromDiskCache() {
        guard let cached = TelosDiskCache.load() else { return }
        applyWireState(cached.state, meta: cached.meta, persistToDisk: false)
        if let sid = cached.activeSessionId, sessions.contains(where: { $0.id == sid }) {
            activeSessionId = sid
        }
    }

    private func scheduleDiskCacheSave() {
        cacheSaveTask?.cancel()
        cacheSaveTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(650))
            guard let self, !Task.isCancelled else { return }
            let wire = WireState(
                seq: 0,
                sessions: self.sessions,
                messages: Array(self.messagesById.values),
                tools: Array(self.toolsById.values),
                tasks: Array(self.tasksById.values),
                resources: Array(self.resourcesById.values),
                runs: Array(self.runsById.values),
                approvals: Array(self.approvalsById.values),
                schedules: Array(self.schedulesById.values),
                spaces: Array(self.spacesById.values)
            )
            let snap = CachedSnapshot(
                state: wire,
                meta: self.meta,
                activeSessionId: self.activeSessionId,
                savedAt: Date().timeIntervalSince1970 * 1000
            )
            TelosDiskCache.save(snap)
            if self.isPaired {
                self.standalone.absorbHostWireState(wire, activeSessionId: self.activeSessionId)
            }
        }
    }

    // MARK: - Pairing, Connection & Seamless Multi-Route Failover

    func connectWithScanOrInput(_ rawInput: String) async -> String? {
        var trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.lowercased().hasPrefix("telos://"),
           let comp = URLComponents(string: trimmed),
           let inner = comp.queryItems?.first(where: { $0.name == "url" })?.value {
            trimmed = inner
        }

        guard let parsed = TelosURLPolicy.parse(trimmed) else {
            return "请输入有效的局域网地址（如 http://192.168.1.12:8787）或自托管 HTTPS 地址。"
        }

        isConnecting = true
        defer { isConnecting = false }

        let comp = URLComponents(url: parsed, resolvingAgainstBaseURL: false)
        let pairCode = comp?.queryItems?.first(where: { $0.name == "code" })?.value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hintNodeId = comp?.queryItems?.first(where: { $0.name == "n" })?.value ?? ""
        let encodedRoutes = comp?.queryItems?.first(where: { $0.name == "r" })?.value ?? ""

        if !pairCode.isEmpty {
            var origins = TelosURLPolicy.decodeBase64UrlOrigins(encodedRoutes)
            let primaryClean = TelosURLPolicy.cleanOriginString(parsed)
            if !origins.contains(primaryClean) {
                origins.insert(primaryClean, at: 0)
            }

            guard let exchanged = await TelosRouteResolver.exchangePairCode(code: pairCode, candidateOrigins: origins) else {
                return "配对二维码已过期或当前网络无法连上电脑端，请在电脑上刷新二维码重试。"
            }

            if let grant = exchanged.payload.sessionCookieValue, !grant.isEmpty {
                TelosKeychain.saveSessionGrant(grant)
            }
            if let nid = exchanged.payload.nodeId, !nid.isEmpty {
                savedNodeId = nid
            } else if !hintNodeId.isEmpty {
                savedNodeId = hintNodeId
            }
            if let serverRoutes = exchanged.payload.routes, !serverRoutes.isEmpty {
                savedRoutes = serverRoutes
            }

            let best = await TelosRouteResolver.selectBestRoute(
                routes: savedRoutes,
                expectedNodeId: savedNodeId.isEmpty ? nil : savedNodeId
            )
            let chosenOrigin = best?.url ?? exchanged.winnerOrigin
            activateOrigin(chosenOrigin, route: best)
            authLocked = false
            authLockMessage = nil
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            await syncSettingsAndAuxiliaryQuietly()
            return nil
        }

        // Manual URL connection
        let clean = TelosURLPolicy.cleanOriginString(parsed)
        let reachable = await TelosRouteResolver.probeHealth(originString: clean, expectedNodeId: nil, timeout: 3.5)
        if !reachable {
            return "无法连接到 \(clean)，请确认电脑端 Telos 正在运行且网络可达。"
        }
        let metaInfo = TelosURLPolicy.classifyOrigin(parsed)
        let route = TelosRoute(kind: metaInfo.kind, label: metaInfo.label, url: clean, priority: metaInfo.priority)
        var merged = savedRoutes.filter { $0.url != clean }
        merged.insert(route, at: 0)
        savedRoutes = merged
        activateOrigin(clean, route: route)
        await verifyAuthAndSync()
        return nil
    }

    func bootstrapConnection() async {
        await reprobeAndSwitchIfBetter(forceReconnect: true)
        await verifyAuthAndSync()
    }

    func checkLocalFollowUps() async {
        guard !isPaired, !authLocked, let main = mainSession else { return }
        if let message = await standalone.checkFollowUps(main.id, canDeliver: { [weak self] in
            guard let self else { return false }
            return !self.isPaired && !self.authLocked && self.mainSession?.id == main.id
        }) {
            syncFromStandalone()
            TelosNotices.shared.standaloneEvent(session: main.id, message: message)
            TelosNotices.shared.recompute()
        }
    }

    func onAppBecameActive() async {
        guard isPaired else { return }
        await reprobeAndSwitchIfBetter(forceReconnect: !wsConnected)
        if let api, !authLocked {
            let before = wsGeneration
            if let wire: WireState = try? await api.request(path: "/api/bootstrap", timeout: 8),
               before == wsGeneration && isPaired && wire.seq >= latestEventSeq {
                applyWireState(wire, meta: nil, persistToDisk: true)
                TelosNotices.shared.recompute()
                TelosNotices.shared.flush()
                TelosNotices.shared.sync()
                TelosNotices.shared.route()
            }
        }
    }

    func reprobeAndSwitchIfBetter(forceReconnect: Bool = false) async {
        guard !savedRoutes.isEmpty else {
            if forceReconnect, !activeOrigin.isEmpty {
                connectWebSocket()
            }
            return
        }
        guard let winner = await TelosRouteResolver.selectBestRoute(
            routes: savedRoutes,
            expectedNodeId: savedNodeId.isEmpty ? nil : savedNodeId
        ) else {
            if forceReconnect, !activeOrigin.isEmpty {
                connectWebSocket()
            }
            return
        }

        let changed = winner.url != activeOrigin
        activeRoute = winner
        if changed {
            activeOrigin = winner.url
            saveConnectionPrefs()
            connectWebSocket()
            showToast(level: "info", text: "已切换至 \(winner.shortBadge)")
        } else if forceReconnect {
            connectWebSocket()
        }
        await syncLatestRoutesQuietly()
    }

    func switchManually(to route: TelosRoute) async {
        UISelectionFeedbackGenerator().selectionChanged()
        activateOrigin(route.url, route: route)
        await verifyAuthAndSync()
        showToast(level: "info", text: "已切换至 \(route.label)")
    }

    private func activateOrigin(_ origin: String, route: TelosRoute?) {
        activeOrigin = origin
        if let route {
            activeRoute = route
        } else if let u = TelosURLPolicy.parse(origin) {
            let m = TelosURLPolicy.classifyOrigin(u)
            activeRoute = TelosRoute(kind: m.kind, label: m.label, url: origin, priority: m.priority)
        }
        isPaired = true
        saveConnectionPrefs()
        connectWebSocket()
    }

    func disconnectHost() {
        flushDeltas()
        TelosNotices.shared.unlink()
        // Snapshot up-to-the-millisecond host state into standalone storage BEFORE disconnecting so nothing disappears!
        let currentWire = WireState(
            seq: meta != nil ? 1 : 0,
            sessions: sessions,
            messages: Array(messagesById.values),
            tools: Array(toolsById.values),
            tasks: Array(tasksById.values),
            resources: Array(resourcesById.values),
            runs: Array(runsById.values),
            approvals: Array(approvalsById.values),
            schedules: Array(schedulesById.values),
            spaces: Array(spacesById.values)
        )
        standalone.absorbHostWireState(currentWire, activeSessionId: activeSessionId, transitionToStandalone: true)
        if let p = persona {
            StandalonePersonaDisk.absorbHostPersona(p, preservingDirty: standalone.dirtyPersonaTargets)
        }
        standalone.saveNow()

        stopWebSocket()
        isPaired = false
        wsConnected = false
        authLocked = false
        liveBrowser = nil
        connectedDevices = []
        defaults.set(false, forKey: Self.kAutoConnect)
        syncFromStandalone()
        showToast(level: "info", text: "已切回手机本机模式（聊天记录、记忆与模型网关已完整保留）")
    }

    // MARK: - Auth & Auxiliary Sync

    func verifyAuthAndSync() async {
        guard let api else { return }
        do {
            let status: AuthStatusBody = try await api.request(path: "/api/auth/status", timeout: 8)
            if status.required && !status.authenticated {
                authLocked = true
                authLockMessage = "当前电脑已启用访问口令，请输入口令或重新扫描电脑端二维码。"
                stopWebSocket()
                return
            }
            authLocked = false
            authLockMessage = nil
            if !wsConnected {
                connectWebSocket()
            }
            await syncSettingsAndAuxiliaryQuietly()
        } catch {
            // Keep cached UI responsive offline; WebSocket reconnect loop will recover
        }
    }

    func unlockWithPasscode(_ token: String) async -> String? {
        guard let api else { return "未配置服务器地址" }
        struct LoginBody: Encodable { let token: String }
        do {
            try await api.requestVoid(path: "/api/auth/login", method: "POST", body: LoginBody(token: token))
            authLocked = false
            authLockMessage = nil
            connectWebSocket()
            await syncSettingsAndAuxiliaryQuietly()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    func syncLatestRoutesQuietly() async {
        guard let api else { return }
        if let synced: RoutesSyncResponse = try? await api.request(path: "/api/network/routes", timeout: 5) {
            if let nid = synced.nodeId, !nid.isEmpty {
                savedNodeId = nid
                TelosNotices.shared.recompute()
                TelosNotices.shared.route()
                TelosNotices.shared.flush()
            }
            if var routes = synced.routes, !routes.isEmpty {
                // Preserve local loopback route (e.g. Simulator http://localhost:8787) so it isn't evicted by LAN IP routes
                let existingLoopbacks = savedRoutes.filter(\.isLoopback)
                for lb in existingLoopbacks where !routes.contains(where: { $0.url == lb.url }) {
                    routes.insert(
                        TelosRoute(kind: "lan", label: "本机回环 (localhost)", url: lb.url, priority: 5),
                        at: 0
                    )
                }
                savedRoutes = routes
                if let matched = routes.first(where: { $0.url == activeOrigin }) {
                    activeRoute = matched
                }
                saveConnectionPrefs()
            }
        }
    }

    private var preferredHostLanIP: String? {
        if let u = URL(string: activeOrigin), let h = u.host?.lowercased(),
           h != "localhost", h != "::1", !h.hasPrefix("127."),
           (activeRoute?.kind == "lan" || activeRoute?.kind == "tailscale") {
            return h
        }
        for r in savedRoutes where (r.kind == "lan" || r.kind == "tailscale") && !r.isLoopback {
            if let h = URL(string: r.url)?.host, !h.isEmpty {
                return h
            }
        }
        return nil
    }

    func syncPortableCredentialsFromHost() async {
        guard let api else { return }
        if let bundle: PortableCredentialsBundle = try? await api.request(path: "/api/mobile/portable-credentials", timeout: 8) {
            standalone.absorbPortableCredentials(bundle, preferredLanHost: preferredHostLanIP)
        }
    }

    func pushStandaloneDeltaIfNeeded() async {
        guard isPaired, let api, let payload = standalone.buildPendingMergePayload() else { return }
        if let resp: StandaloneDeltaMergeResponse = try? await api.request(
            path: "/api/mobile/merge-standalone",
            method: "POST",
            body: payload,
            timeout: 15
        ), resp.ok {
            standalone.clearDirtyStandaloneDelta()
            if let nextWire = resp.state {
                applyWireState(nextWire, meta: meta, persistToDisk: true)
            }
        }
    }

    func syncSettingsAndAuxiliaryQuietly() async {
        await syncLatestRoutesQuietly()
        await pushStandaloneDeltaIfNeeded()
        if let api, let status: FollowUpStatus = try? await api.request(
            path: "/api/settings/follow-ups", method: "POST",
            body: FollowUpChange(zone: TimeZone.current.identifier), timeout: 6
        ), isPaired {
            standalone.followUps.configure(FollowUpChange(mode: status.mode))
        }
        await refreshSettings()
        await syncPortableCredentialsFromHost()
        await syncAllSpaceBundlesFromHost()
        if let api, let snap: PersonaSnapshot = try? await api.request(path: "/api/persona", timeout: 6) {
            persona = snap
            StandalonePersonaDisk.absorbHostPersona(snap, preservingDirty: standalone.dirtyPersonaTargets)
            let clean = snap.assistantName.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty {
                assistantName = clean
                defaults.set(clean, forKey: Self.kAssistantName)
            }
            await syncCustomAvatarIfNeeded(serverTimestamp: snap.avatarUpdatedAt)
        }
    }

    // MARK: - Realtime WebSocket Engine (/ws)

    func connectWebSocket() {
        stopWebSocket()
        guard isPaired, !authLocked, !activeOrigin.isEmpty else { return }
        guard let req = TelosAPIClient.makeWebSocketRequest(origin: activeOrigin) else { return }

        isShuttingDownWS = false
        wsGeneration &+= 1
        let gen = wsGeneration

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 20
        cfg.httpShouldSetCookies = false
        let session = URLSession(configuration: cfg)
        let task = session.webSocketTask(with: req)
        self.wsSession = session
        task.maximumMessageSize = 16 * 1024 * 1024
        self.wsTask = task
        task.resume()

        listenNextWSFrame(task: task, generation: gen)
        pingTimerTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(22))
                guard let self, !Task.isCancelled, self.wsGeneration == gen else { break }
                do {
                    try await task.send(.string("{\"t\":\"ping\"}"))
                } catch {
                    guard self.wsGeneration == gen else { break }
                    task.cancel(with: .goingAway, reason: nil)
                    break
                }
            }
        }
    }

    func stopWebSocket() {
        flushDeltas()
        isShuttingDownWS = true
        wsGeneration &+= 1
        reconnectTask?.cancel()
        reconnectTask = nil
        pingTimerTask?.cancel()
        pingTimerTask = nil
        wsTask?.cancel(with: .goingAway, reason: nil)
        wsTask = nil
        wsSession?.invalidateAndCancel()
        wsSession = nil
        wsConnected = false
    }

    private func listenNextWSFrame(task: URLSessionWebSocketTask, generation: Int) {
        task.receive { [weak self] result in
            Task { @MainActor [weak self] in
                guard let self, self.wsGeneration == generation, !self.isShuttingDownWS else { return }
                switch result {
                case .success(let msg):
                    self.wsConnected = true
                    self.retryAttempt = 0
                    let rawText: String?
                    switch msg {
                    case .string(let s): rawText = s
                    case .data(let d): rawText = String(data: d, encoding: .utf8)
                    @unknown default: rawText = nil
                    }
                    if let rawText {
                        self.handleWSMessage(rawText)
                    }
                    self.listenNextWSFrame(task: task, generation: generation)

                case .failure:
                    self.flushDeltas()
                    self.wsConnected = false
                    self.scheduleWSReconnect(generation: generation)
                }
            }
        }
    }

    private func scheduleWSReconnect(generation: Int) {
        guard !isShuttingDownWS, isPaired, !authLocked else { return }
        reconnectTask?.cancel()
        let attempt = retryAttempt
        retryAttempt += 1
        let delayMs = min(12_000, Int(900.0 * pow(1.65, Double(min(attempt, 6)))))
        reconnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(delayMs))
            guard let self, !Task.isCancelled, self.wsGeneration == generation else { return }
            // Check if disconnect was caused by passcode requirement or revoked grant (HTTP 401)
            if let api = self.api,
               let status: AuthStatusBody = try? await api.request(path: "/api/auth/status", timeout: 4),
               status.required && !status.authenticated {
                self.authLocked = true
                self.authLockMessage = "当前通道需要验证访问口令，请输入口令或重新扫描电脑端二维码。"
                self.stopWebSocket()
                return
            }
            if attempt >= 1 {
                await self.reprobeAndSwitchIfBetter(forceReconnect: true)
            } else {
                self.connectWebSocket()
            }
        }
    }

    private func handleWSMessage(_ text: String) {
        guard let data = text.data(using: .utf8) else { return }
        // Fast check for browser push which reuses `state` key with LiveBrowserState
        if text.contains("\"t\":\"browser\"") || text.contains("\"t\": \"browser\"") {
            if let bEnv = try? JSONDecoder().decode(BrowserPushEnvelope.self, from: data),
               let bState = bEnv.state {
                liveBrowser = bState
            }
            return
        }

        guard let env = try? JSONDecoder().decode(RawServerMessage.self, from: data) else { return }
        switch env.t {
        case "ready":
            if let wire = env.state {
                latestEventSeq = wire.seq
                applyWireState(wire, meta: env.meta, persistToDisk: true)
                TelosNotices.shared.recompute()
                TelosNotices.shared.sync()
                TelosNotices.shared.flush()
                TelosNotices.shared.route()
            }
        case "event":
            if let ev = env.event {
                applyHarnessEvent(ev)
                let n = TelosNotices.shared
                switch ev.type {
                case "run.finished", "message.upsert", "session.removed", "approval.requested", "approval.resolved", "notifications.read":
                    n.recompute()
                    if ev.type.hasPrefix("approval.") { n.updateBadge() }
                    n.route()
                case "schedule.upsert", "schedule.removed":
                    scheduleDiskCacheSave()
                    n.rebuild()
                    n.sync()
                    n.route()
                default: break
                }
            }
        case "kicked":
            stopWebSocket()
            authLocked = true
            authLockMessage = env.reason ?? "该设备已被电脑端移除，请重新扫码配对。"
        default:
            break
        }
    }

    private func applyWireState(_ wire: WireState, meta nextMeta: DaemonMeta?, persistToDisk: Bool) {
        if let nextMeta {
            self.meta = nextMeta
            if let name = nextMeta.assistantName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
                assistantName = name
                defaults.set(name, forKey: Self.kAssistantName)
            }
        }

        // A replacement snapshot supersedes all fragments from the previous state.
        pendingDeltas.removeAll()
        sessions = wire.sessions.sorted { $0.updatedAt > $1.updatedAt }
        messagesById = Dictionary(uniqueKeysWithValues: wire.messages.map { ($0.id, $0) })
        toolsById = Dictionary(uniqueKeysWithValues: wire.tools.map { ($0.callId, $0) })
        tasksById = Dictionary(uniqueKeysWithValues: wire.tasks.map { ($0.id, $0) })
        resourcesById = Dictionary(uniqueKeysWithValues: wire.resources.map { ($0.id, $0) })
        runsById = Dictionary(uniqueKeysWithValues: wire.runs.map { ($0.id, $0) })
        approvalsById = Dictionary(uniqueKeysWithValues: wire.approvals.map { ($0.id, $0) })
        schedulesById = Dictionary(uniqueKeysWithValues: (wire.schedules ?? []).map { ($0.id, $0) })
        if let wireSpaces = wire.spaces {
            spacesById = Dictionary(uniqueKeysWithValues: wireSpaces.map { ($0.id, $0) })
        }

        if let cur = activeSessionId, sessions.contains(where: { $0.id == cur }) {
            // keep current session
        } else {
            activeSessionId = mainSession?.id ?? sessions.first?.id
        }

        // Mirror host WireState into standalone continuity storage & preserve any unmerged standalone messages until push completes
        standalone.absorbHostWireState(wire, activeSessionId: activeSessionId)
        if standalone.hasDirtyStandaloneDelta {
            sessions = standalone.sessions
            messagesById = standalone.messagesById
            toolsById = standalone.toolsById
            tasksById = standalone.tasksById
            resourcesById = standalone.resourcesById
            spacesById = standalone.spacesById
            Task { await self.pushStandaloneDeltaIfNeeded() }
        }

        if persistToDisk {
            scheduleDiskCacheSave()
        }
    }

    private func applyHarnessEvent(_ ev: RawHarnessEvent) {
        latestEventSeq = max(latestEventSeq, ev.seq)
        if ev.type == "message.delta" {
            guard case .object(let obj) = ev.payload,
                  case .string(let mid) = obj["messageId"],
                  case .string(let delta) = obj["delta"], !delta.isEmpty,
                  let message = messagesById[mid] else { return }
            if message.text.isEmpty {
                messagesById[mid]?.text = delta
            } else {
                pendingDeltas[mid, default: ""].append(delta)
                scheduleStreamRefresh()
            }
            return
        }

        // Preserve event order, especially before a final upsert or run cancellation.
        flushDeltas()
        guard let payloadData = try? JSONEncoder().encode(ev.payload) else { return }
        let dec = JSONDecoder()
        switch ev.type {
        case "session.upsert":
            if let session = try? dec.decode(TelosSession.self, from: payloadData) {
                var rest = sessions.filter { $0.id != session.id }
                rest.append(session)
                sessions = rest.sorted { $0.updatedAt > $1.updatedAt }
                if activeSessionId == nil { activeSessionId = session.id }
                scheduleDiskCacheSave()
            }
        case "session.removed":
            if case .object(let obj) = ev.payload, case .string(let id) = obj["id"] {
                sessions.removeAll { $0.id == id }
                messagesById = messagesById.filter { $0.value.sessionId != id }
                toolsById = toolsById.filter { $0.value.sessionId != id }
                tasksById = tasksById.filter { $0.value.sessionId != id }
                runsById = runsById.filter { $0.value.sessionId != id }
                approvalsById = approvalsById.filter { $0.value.sessionId != id }
                if activeSessionId == id {
                    activeSessionId = mainSession?.id ?? sessions.first?.id
                }
                scheduleDiskCacheSave()
            }
        case "message.upsert":
            if let message = try? dec.decode(TelosMessage.self, from: payloadData) {
                messagesById[message.id] = message
                scheduleDiskCacheSave()
            }
        case "tool.started", "tool.finished":
            if let tool = try? dec.decode(ToolCallRecord.self, from: payloadData) {
                toolsById[tool.callId] = tool
                if ev.type == "tool.finished" {
                    scheduleDiskCacheSave()
                }
            }
        case "task.upsert":
            if let task = try? dec.decode(TelosTask.self, from: payloadData) {
                tasksById[task.id] = task
                scheduleDiskCacheSave()
            }
        case "task.removed":
            if case .object(let obj) = ev.payload, case .string(let id) = obj["id"] {
                tasksById.removeValue(forKey: id)
                scheduleDiskCacheSave()
            }
        case "resource.upsert":
            if let res = try? dec.decode(TelosResource.self, from: payloadData) {
                resourcesById[res.id] = res
                scheduleDiskCacheSave()
            }
        case "resource.removed":
            if case .object(let obj) = ev.payload, case .string(let id) = obj["id"] {
                resourcesById.removeValue(forKey: id)
                scheduleDiskCacheSave()
            }
        case "run.started", "run.finished":
            if let run = try? dec.decode(TelosRun.self, from: payloadData) {
                let wasRunning = runsById[run.id]?.status == "running"
                runsById[run.id] = run
                if ev.type == "run.finished" {
                    if wasRunning && run.agent == "dispatcher" && run.status == "completed" {
                        celebrateCompanion(haptic: false)
                    }
                    scheduleDiskCacheSave()
                }
            }
        case "approval.requested":
            if let app = try? dec.decode(TelosApproval.self, from: payloadData) {
                approvalsById[app.id] = app
                UINotificationFeedbackGenerator().notificationOccurred(.warning)
            }
        case "approval.resolved":
            if let app = try? dec.decode(TelosApproval.self, from: payloadData) {
                approvalsById[app.id] = app
            }
        case "schedule.upsert":
            if let sc = try? dec.decode(TelosSchedule.self, from: payloadData) {
                schedulesById[sc.id] = sc
            }
        case "schedule.removed":
            if case .object(let obj) = ev.payload, case .string(let id) = obj["id"] {
                schedulesById.removeValue(forKey: id)
            }
        case "space.upsert":
            if let sp = try? dec.decode(TelosSpaceSummary.self, from: payloadData) {
                spacesById[sp.id] = sp
                standalone.spacesById[sp.id] = sp
                refreshingSpaceIds.remove(sp.id)
                scheduleDiskCacheSave()
                Task { [weak self] in
                    await self?.mirrorSingleSpaceBundleFromHost(id: sp.id)
                }
            }
        case "space.removed":
            if case .object(let obj) = ev.payload, case .string(let id) = obj["id"] {
                spacesById.removeValue(forKey: id)
                standalone.spacesById.removeValue(forKey: id)
                SpaceLocalStorage.deleteLocalSpace(id: id)
                refreshingSpaceIds.remove(id)
                spaceDataRevision &+= 1
                scheduleDiskCacheSave()
            }
        case "persona.updated":
            if case .object(let obj) = ev.payload {
                if case .string(let name) = obj["assistantName"] {
                    let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !clean.isEmpty {
                        assistantName = clean
                        defaults.set(clean, forKey: Self.kAssistantName)
                    }
                }
                if let avatarField = obj["avatarUpdatedAt"] {
                    switch avatarField {
                    case .number(let ts):
                        Task { await self.syncCustomAvatarIfNeeded(serverTimestamp: ts) }
                    case .null:
                        self.clearLocalCustomAvatar()
                    default:
                        break
                    }
                }
            }
        case "notifications.read":
            if let read = try? dec.decode([String:Int].self, from: payloadData) {
                for (id, seq) in read { TelosNotices.shared.acceptRead(id, seq) }
            }
        case "notice":
            if case .object(let obj) = ev.payload,
               case .string(let text) = obj["text"] {
                let level: String
                if case .string(let lv) = obj["level"] { level = lv } else { level = "info" }
                showToast(level: level, text: text)
            }
        default:
            break
        }
    }

    // MARK: - User Actions (Chat, Approvals, Tasks, Schedules, Persona, Settings)

    func showToast(level: String = "info", text: String) {
        guard level == "warn" || level == "error" else { return }
        let banner = ToastBanner(id: UUID().uuidString, level: level, text: text)
        toast = banner
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(2.8))
            if self?.toast?.id == banner.id {
                self?.toast = nil
            }
        }
    }

    private func handleAPIError(_ error: Error) {
        if let apiErr = error as? TelosAPIError,
           case .unauthorized(_, let msg) = apiErr {
            authLocked = true
            authLockMessage = msg
            stopWebSocket()
            return
        }
        showToast(level: "error", text: error.localizedDescription)
    }

    func selectSession(_ id: String) {
        UISelectionFeedbackGenerator().selectionChanged()
        activeSessionId = id
        showSessionDrawer = false
        if isPaired {
            scheduleDiskCacheSave()
        } else {
            standalone.activeSessionId = id
            standalone.scheduleSave()
        }
    }

    func createNewSession(title: String = "新旁聊") async {
        if !isPaired {
            let created = standalone.createSession(title: title, sourceID: activeSession?.id)
            activeSessionId = created.id
            showSessionDrawer = false
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            return
        }
        guard let api else { return }
        struct Body: Encodable { let title: String; let sourceID: String? }
        do {
            let created: TelosSession = try await api.request(
                path: "/api/sessions",
                method: "POST",
                body: Body(title: title, sourceID: activeSession?.id)
            )
            if !sessions.contains(where: { $0.id == created.id }) {
                sessions.insert(created, at: 0)
            }
            activeSessionId = created.id
            showSessionDrawer = false
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        } catch {
            handleAPIError(error)
        }
    }

    func deleteSession(_ id: String) async {
        if !isPaired {
            standalone.deleteSession(id)
            return
        }
        guard let api else { return }
        do {
            try await api.requestVoid(path: "/api/sessions/\(id)", method: "DELETE")
            sessions.removeAll { $0.id == id }
            if activeSessionId == id {
                activeSessionId = mainSession?.id ?? sessions.first?.id
            }
        } catch {
            handleAPIError(error)
        }
    }

    func sendMessage(text: String, drafts: [PendingAttachmentDraft]) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !drafts.isEmpty else { return false }

        if !isPaired {
            let sid = activeSession?.id ?? standalone.ensureMainSession().id
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            return standalone.sendUserMessage(sessionId: sid, text: trimmed, drafts: drafts)
        }

        guard let api else { return false }
        // Ensure an active session exists
        if activeSession == nil {
            await createNewSession()
        }
        guard let sid = activeSession?.id else { return false }

        struct UploadBody: Encodable {
            let name: String
            let mimeType: String
            let dataBase64: String
        }
        struct SendBody: Encodable {
            let text: String
            let attachmentIds: [String]?
        }

        do {
            var uploadedIds: [String] = []
            for item in drafts {
                let uploaded: TelosAttachment = try await api.request(
                    path: "/api/attachments",
                    method: "POST",
                    body: UploadBody(
                        name: item.name,
                        mimeType: item.mimeType,
                        dataBase64: item.data.base64EncodedString()
                    ),
                    timeout: 45
                )
                uploadedIds.append(uploaded.id)
            }

            try await api.requestVoid(
                path: "/api/sessions/\(sid)/messages",
                method: "POST",
                body: SendBody(
                    text: trimmed,
                    attachmentIds: uploadedIds.isEmpty ? nil : uploadedIds
                )
            )
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func cancelActiveRun() async {
        guard let run = activeRunningRun else { return }
        if !isPaired {
            standalone.cancelRun(runId: run.id)
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            return
        }
        guard let api else { return }
        do {
            try await api.requestVoid(path: "/api/runs/\(run.id)/cancel", method: "POST")
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        } catch {
            handleAPIError(error)
        }
    }

    func resolveApproval(_ approval: TelosApproval, approved: Bool) async {
        if !isPaired {
            standalone.resolveApproval(id: approval.id, approved: approved)
            return
        }
        guard let api else { return }
        struct Body: Encodable { let decision: String }
        do {
            try await api.requestVoid(
                path: "/api/approvals/\(approval.id)",
                method: "POST",
                body: Body(decision: approved ? "approved" : "denied")
            )
            var updated = approval
            updated.status = approved ? "approved" : "denied"
            approvalsById[approval.id] = updated
            UINotificationFeedbackGenerator().notificationOccurred(approved ? .success : .warning)
        } catch {
            handleAPIError(error)
        }
    }

    // MARK: - Tasks & Schedules

    func createTask(title: String, objective: String, parentId: String? = nil) async -> Bool {
        if !isPaired {
            let sid = activeSession?.id ?? standalone.ensureMainSession().id
            _ = standalone.createTask(sessionId: sid, title: title, objective: objective, parentId: parentId)
            return true
        }
        guard let api else { return false }
        struct Body: Encodable {
            let title: String
            let objective: String
            let sessionId: String?
            let parentId: String?
        }
        do {
            let created: TelosTask = try await api.request(
                path: "/api/tasks",
                method: "POST",
                body: Body(title: title, objective: objective, sessionId: activeSession?.id, parentId: parentId)
            )
            tasksById[created.id] = created
            scheduleDiskCacheSave()
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func patchTask(_ task: TelosTask, title: String? = nil, objective: String? = nil, phase: String? = nil) async -> Bool {
        if !isPaired {
            return standalone.patchTask(id: task.id, title: title, objective: objective, phase: phase) != nil
        }
        guard let api else { return false }
        struct Body: Encodable {
            let title: String?
            let objective: String?
            let phase: String?
        }
        do {
            let updated: TelosTask = try await api.request(
                path: "/api/tasks/\(task.id)",
                method: "PATCH",
                body: Body(title: title, objective: objective, phase: phase)
            )
            tasksById[updated.id] = updated
            scheduleDiskCacheSave()
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func updateTaskPhase(_ task: TelosTask, phase: String) async {
        _ = await patchTask(task, phase: phase)
    }

    func deleteTask(_ task: TelosTask) async {
        if !isPaired {
            standalone.deleteTask(id: task.id)
            return
        }
        guard let api else { return }
        do {
            try await api.requestVoid(path: "/api/tasks/\(task.id)", method: "DELETE")
            for child in tasksById.values where child.parentId == task.id {
                tasksById.removeValue(forKey: child.id)
            }
            tasksById.removeValue(forKey: task.id)
            scheduleDiskCacheSave()
        } catch let apiErr as TelosAPIError {
            if case .serverError(let status, _) = apiErr, status == 404 {
                _ = await patchTask(task, phase: "cancelled")
                tasksById.removeValue(forKey: task.id)
                scheduleDiskCacheSave()
                return
            }
            handleAPIError(apiErr)
        } catch {
            handleAPIError(error)
        }
    }

    func discussTask(_ task: TelosTask) {
        if sessions.contains(where: { $0.id == task.sessionId }) {
            activeSessionId = task.sessionId
        }
        draftInjectionText = "关于事务「\(task.title)」："
        selectedTab = .chat
    }

    func createSchedule(name: String, prompt: String, cron: String) async -> Bool {
        guard isPaired else { return false }
        return TelosNotices.shared.submit(name: name, prompt: prompt, cron: cron)
    }

    func toggleSchedule(_ schedule: TelosSchedule, enabled: Bool) async {
        guard isPaired else { showToast(level: "warn", text: "请连接电脑后修改任务"); return }
        TelosNotices.shared.edit(schedule, enabled: enabled)
    }

    func runScheduleNow(_ schedule: TelosSchedule) async {
        if !isPaired {
            let sid = activeSession?.id ?? standalone.ensureMainSession().id
            _ = standalone.sendUserMessage(sessionId: sid, text: schedule.prompt, drafts: [])
            showToast(level: "info", text: "已在手机本机触发任务：\(schedule.name)")
            return
        }
        guard let api else { return }
        do {
            try await api.requestVoid(path: "/api/schedules/\(schedule.id)/run", method: "POST")
            showToast(level: "info", text: "已在后台运行「\(schedule.name)」，完成后将汇报至主聊")
        } catch {
            handleAPIError(error)
        }
    }

    func deleteSchedule(_ schedule: TelosSchedule) async {
        guard isPaired else { showToast(level: "warn", text: "请连接电脑后删除任务"); return }
        TelosNotices.shared.edit(schedule)
    }

    // MARK: - Resources & Persona

    func patchResource(_ resource: TelosResource, online: Bool? = nil, needsApproval: Bool? = nil) async {
        _ = await updateResource(
            resource,
            payload: PatchResourcePayload(online: online, needsApproval: needsApproval)
        )
    }

    func updateResource(_ resource: TelosResource, payload: PatchResourcePayload) async -> Bool {
        if !isPaired {
            return standalone.updateResource(id: resource.id, payload: payload) != nil
        }
        guard let api else { return false }
        do {
            let updated: TelosResource = try await api.request(
                path: "/api/resources/\(resource.id)",
                method: "PATCH",
                body: payload
            )
            resourcesById[updated.id] = updated
            scheduleDiskCacheSave()
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func deleteResource(_ resource: TelosResource) async {
        if !isPaired {
            standalone.deleteResource(id: resource.id)
            showToast(level: "info", text: "已删除资源：\(resource.name)")
            return
        }
        guard let api else { return }
        do {
            try await api.requestVoid(path: "/api/resources/\(resource.id)", method: "DELETE")
            resourcesById.removeValue(forKey: resource.id)
            scheduleDiskCacheSave()
            showToast(level: "info", text: "已删除资源：\(resource.name)")
        } catch {
            handleAPIError(error)
        }
    }

    private static var localCustomAvatarURL: URL? {
        guard let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        let dir = appSupport.appendingPathComponent("TelosCache", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("custom_avatar.jpg")
    }

    private func loadCachedCustomAvatar() {
        guard let url = Self.localCustomAvatarURL,
              let data = try? Data(contentsOf: url),
              let img = UIImage(data: data) else {
            return
        }
        customAvatarImage = img
    }

    private func clearLocalCustomAvatar() {
        customAvatarImage = nil
        defaults.removeObject(forKey: Self.kAvatarUpdatedAt)
        if let url = Self.localCustomAvatarURL {
            try? FileManager.default.removeItem(at: url)
        }
    }

    private func syncCustomAvatarIfNeeded(serverTimestamp: Double?) async {
        guard let serverTimestamp else { return }
        let localTs = defaults.double(forKey: Self.kAvatarUpdatedAt)
        if customAvatarImage != nil && abs(serverTimestamp - localTs) < 1 {
            return
        }
        guard let api else { return }
        if let data = try? await api.fetchAuthorizedData(pathOrURL: "/api/persona/avatar", timeout: 12),
           let img = UIImage(data: data) {
            customAvatarImage = img
            defaults.set(serverTimestamp, forKey: Self.kAvatarUpdatedAt)
            if let url = Self.localCustomAvatarURL {
                try? data.write(to: url, options: .atomic)
            }
        }
    }

    func updateAssistantAvatar(_ pickedImage: UIImage) async {
        let cropped = Self.squareCroppedJPEG(from: pickedImage, targetDimension: 512)
        guard let jpegData = cropped.data, let preview = UIImage(data: jpegData) else {
            showToast(level: "error", text: "无法处理所选图片")
            return
        }

        // Update UI and local cache immediately
        customAvatarImage = preview
        let nowMs = Date().timeIntervalSince1970 * 1000
        defaults.set(nowMs, forKey: Self.kAvatarUpdatedAt)
        if let url = Self.localCustomAvatarURL {
            try? jpegData.write(to: url, options: .atomic)
        }
        UINotificationFeedbackGenerator().notificationOccurred(.success)

        if !isPaired {
            persona = StandalonePersonaDisk.snapshot(avatarUpdatedAt: nowMs)
            showToast(level: "info", text: "已更新助手形象")
            return
        }
        guard let api else { return }
        struct Body: Encodable { let dataBase64: String }
        struct Resp: Decodable { let ok: Bool; let avatarUpdatedAt: Double? }
        do {
            let res: Resp = try await api.request(
                path: "/api/persona/avatar",
                method: "POST",
                body: Body(dataBase64: jpegData.base64EncodedString()),
                timeout: 30
            )
            if let ts = res.avatarUpdatedAt {
                defaults.set(ts, forKey: Self.kAvatarUpdatedAt)
            }
            showToast(level: "info", text: "已更新助手形象")
        } catch {
            showToast(level: "info", text: "已更新本机助手形象")
        }
    }

    private static func squareCroppedJPEG(from source: UIImage, targetDimension: CGFloat) -> (image: UIImage, data: Data?) {
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1.0
        let size = CGSize(width: targetDimension, height: targetDimension)
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        let rendered = renderer.image { _ in
            let srcW = max(1, source.size.width)
            let srcH = max(1, source.size.height)
            let scale = max(targetDimension / srcW, targetDimension / srcH)
            let drawW = srcW * scale
            let drawH = srcH * scale
            let rect = CGRect(
                x: (targetDimension - drawW) / 2,
                y: (targetDimension - drawH) / 2,
                width: drawW,
                height: drawH
            )
            source.draw(in: rect)
        }
        return (rendered, rendered.jpegData(compressionQuality: 0.86))
    }

    func refreshPersona() async {
        if !isPaired {
            let avTs = defaults.double(forKey: Self.kAvatarUpdatedAt)
            let snap = StandalonePersonaDisk.snapshot(avatarUpdatedAt: avTs > 0 ? avTs : nil)
            persona = snap
            if !snap.assistantName.isEmpty {
                assistantName = snap.assistantName
            }
            return
        }
        guard let api else { return }
        do {
            let snap: PersonaSnapshot = try await api.request(path: "/api/persona")
            persona = snap
            if !snap.assistantName.isEmpty {
                assistantName = snap.assistantName
            }
            await syncCustomAvatarIfNeeded(serverTimestamp: snap.avatarUpdatedAt)
        } catch {
            handleAPIError(error)
        }
    }

    func savePersonaTarget(target: String, content: String) async -> Bool {
        if !isPaired {
            guard let res = StandalonePersonaDisk.writeTarget(target, content: content, mode: "replace") else {
                showToast(level: "error", text: "无法保存档案")
                return false
            }
            standalone.markPersonaDirty(res.canonical)
            assistantName = res.assistantName
            defaults.set(res.assistantName, forKey: Self.kAssistantName)
            let avTs = defaults.double(forKey: Self.kAvatarUpdatedAt)
            persona = StandalonePersonaDisk.snapshot(avatarUpdatedAt: avTs > 0 ? avTs : nil)
            showToast(level: "info", text: "已保存档案")
            return true
        }
        guard let api else { return false }
        struct Body: Encodable {
            let target: String
            let content: String
            let mode: String
        }
        do {
            let snap: PersonaSnapshot = try await api.request(
                path: "/api/persona",
                method: "PUT",
                body: Body(target: target, content: content, mode: "replace")
            )
            persona = snap
            StandalonePersonaDisk.absorbHostPersona(snap, preservingDirty: standalone.dirtyPersonaTargets)
            showToast(level: "info", text: "已保存档案")
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func updateAssistantName(_ name: String) async -> Bool {
        if !isPaired {
            let nextName = StandalonePersonaDisk.setAssistantName(name)
            standalone.markPersonaDirty("IDENTITY.md")
            assistantName = nextName
            defaults.set(nextName, forKey: Self.kAssistantName)
            let avTs = defaults.double(forKey: Self.kAvatarUpdatedAt)
            persona = StandalonePersonaDisk.snapshot(avatarUpdatedAt: avTs > 0 ? avTs : nil)
            showToast(level: "info", text: "已更新助手昵称")
            return true
        }
        guard let api else { return false }
        struct Body: Encodable { let name: String }
        struct Resp: Decodable { let ok: Bool; let assistantName: String }
        do {
            let res: Resp = try await api.request(path: "/api/persona/name", method: "POST", body: Body(name: name))
            assistantName = res.assistantName
            defaults.set(res.assistantName, forKey: Self.kAssistantName)
            showToast(level: "info", text: "已更新助手昵称")
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func deleteRelationship(target: String) async {
        if !isPaired {
            _ = StandalonePersonaDisk.deleteRelationship(target)
            let avTs = defaults.double(forKey: Self.kAvatarUpdatedAt)
            persona = StandalonePersonaDisk.snapshot(avatarUpdatedAt: avTs > 0 ? avTs : nil)
            return
        }
        guard let api else { return }
        let encoded = target.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? target
        do {
            let snap: PersonaSnapshot = try await api.request(path: "/api/persona?target=\(encoded)", method: "DELETE")
            persona = snap
        } catch {
            handleAPIError(error)
        }
    }

    // MARK: - Settings, Models, Connectors, Sync & Live Browser

    func refreshSettings() async {
        if !isPaired {
            settings = standalone.buildSettingsState()
            return
        }
        guard let api else { return }
        do {
            let s: SettingsState = try await api.request(path: "/api/settings")
            settings = s
        } catch {
            // silent when called in background
        }
    }

    func applySettingsPatch(_ patch: SettingsPatch) async -> Bool {
        if !isPaired {
            standalone.applySettingsPatch(patch)
            return true
        }
        guard let api else { return false }
        do {
            let next: SettingsState = try await api.request(path: "/api/settings", method: "POST", body: patch)
            settings = next
            await syncPortableCredentialsFromHost()
            if var m = meta {
                m.approval = next.approval
                meta = m
            }
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func refreshDevices() async {
        guard let api else { return }
        if let resp: DevicesResponse = try? await api.request(path: "/api/devices") {
            connectedDevices = resp.devices
        }
    }

    func kickDevice(_ id: String) async {
        guard let api else { return }
        do {
            try await api.requestVoid(path: "/api/devices/\(id)", method: "DELETE")
            await refreshDevices()
            showToast(level: "info", text: "已断开该设备")
        } catch {
            handleAPIError(error)
        }
    }

    func discoverModelOptions(protocolType: String, baseUrl: String, apiKey: String?, endpointId: String?) async -> ModelDiscoverResult {
        if !isPaired {
            return await standalone.discoverModels(protocolType: protocolType, baseUrl: baseUrl, apiKey: apiKey, endpointId: endpointId)
        }
        guard let api else {
            return ModelDiscoverResult(ok: false, latencyMs: 0, models: [], gatewayCount: 0, mcpCount: 0, warnings: nil, error: "未连接电脑端")
        }
        struct Body: Encodable {
            let `protocol`: String
            let baseUrl: String
            let apiKey: String?
            let endpointId: String?
        }
        do {
            return try await api.request(
                path: "/api/settings/models/discover",
                method: "POST",
                body: Body(protocol: protocolType, baseUrl: baseUrl, apiKey: apiKey, endpointId: endpointId)
            )
        } catch {
            return ModelDiscoverResult(ok: false, latencyMs: 0, models: [], gatewayCount: 0, mcpCount: 0, warnings: nil, error: error.localizedDescription)
        }
    }

    func testModelEndpoint(protocolType: String, baseUrl: String, apiKey: String?, endpointId: String?, model: String) async -> ModelTestResult {
        if !isPaired {
            return await standalone.testModel(protocolType: protocolType, baseUrl: baseUrl, apiKey: apiKey, endpointId: endpointId, model: model)
        }
        guard let api else {
            return ModelTestResult(ok: false, latencyMs: 0, reply: nil, error: "未连接电脑端")
        }
        struct Body: Encodable {
            let `protocol`: String
            let baseUrl: String
            let apiKey: String?
            let endpointId: String?
            let model: String
        }
        do {
            return try await api.request(
                path: "/api/settings/models/test",
                method: "POST",
                body: Body(protocol: protocolType, baseUrl: baseUrl, apiKey: apiKey, endpointId: endpointId, model: model)
            )
        } catch {
            return ModelTestResult(ok: false, latencyMs: 0, reply: nil, error: error.localizedDescription)
        }
    }

    func probeExternalConnector(serverId: String?, url: String, bearerToken: String?) async -> ExternalServerProbeResult {
        if !isPaired {
            return await standalone.probeExternalServer(serverId: serverId, url: url, bearerToken: bearerToken)
        }
        guard let api else {
            return ExternalServerProbeResult(ok: false, latencyMs: 0, tools: [], error: "未连接电脑端")
        }
        struct Body: Encodable {
            let serverId: String?
            let url: String
            let bearerToken: String?
        }
        do {
            return try await api.request(
                path: "/api/settings/external/probe",
                method: "POST",
                body: Body(serverId: serverId, url: url, bearerToken: bearerToken),
                timeout: 20
            )
        } catch {
            return ExternalServerProbeResult(ok: false, latencyMs: 0, tools: [], error: error.localizedDescription)
        }
    }

    func syncStandaloneDataToHost() async {
        await pushStandaloneDeltaIfNeeded()
        guard isPaired, let api else { return }
        struct CreateResBody: Encodable {
            let kind: String
            let categoryLabel: String?
            let icon: String?
            let fields: [String: String]?
            let name: String
            let description: String
            let content: String?
            let envName: String?
            let secret: String?
            let tags: [String]
            let needsApproval: Bool
        }
        struct PersonaPutBody: Encodable {
            let target: String
            let content: String
            let mode: String
        }
        var syncedCount = 0
        let hostExistingNames = Set(resourcesById.values.map { "\($0.kind)|\($0.name)" })
        for res in standalone.resourcesById.values where !res.id.hasPrefix("mcp-") {
            if hostExistingNames.contains("\(res.kind)|\(res.name)") { continue }
            let sec = StandaloneVault.load(scope: "res", id: res.id)
            if let created: TelosResource = try? await api.request(
                path: "/api/resources",
                method: "POST",
                body: CreateResBody(
                    kind: res.kind,
                    categoryLabel: res.categoryLabel,
                    icon: res.icon,
                    fields: res.fields,
                    name: res.name,
                    description: res.description,
                    content: res.content,
                    envName: res.envName,
                    secret: sec,
                    tags: res.tags,
                    needsApproval: res.needsApproval
                )
            ) {
                resourcesById[created.id] = created
                syncedCount += 1
            }
        }
        let localPersona = StandalonePersonaDisk.snapshot(avatarUpdatedAt: nil)
        for rel in localPersona.relationships {
            let _: PersonaSnapshot? = try? await api.request(
                path: "/api/persona",
                method: "PUT",
                body: PersonaPutBody(target: rel.target, content: rel.content, mode: "replace")
            )
            syncedCount += 1
        }
        await refreshPersona()
        showToast(level: "info", text: syncedCount > 0 ? "已同步 \(syncedCount) 项手机单机数据到主电脑" : "手机单机暂无新增资源或关系档案需合并")
    }

    // MARK: - AI-Generated Spaces (Mini-Apps)

    func openSpace(_ id: String) {
        selectedTab = .spaces
        activeSpaceIdToOpen = id
    }

    func openChatFromSpace(space: TelosSpaceSummary, prompt: String, autoSend: Bool) {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if let main = mainSession {
            activeSessionId = main.id
        }
        selectedTab = .chat
        if autoSend {
            Task {
                _ = await sendMessage(text: trimmed, drafts: [])
            }
        } else {
            draftInjectionText = trimmed
        }
    }

    func syncAllSpaceBundlesFromHost() async {
        guard isPaired, let api else { return }
        if let bundles: [TelosSpaceBundle] = try? await api.request(path: "/api/spaces/bundles", timeout: 15) {
            var hostIds = Set<String>()
            for bundle in bundles {
                hostIds.insert(bundle.space.id)
                SpaceLocalStorage.saveMirroredBundle(bundle)
                spacesById[bundle.space.id] = bundle.space
                standalone.spacesById[bundle.space.id] = bundle.space
            }
            SpaceLocalStorage.pruneToHostIds(hostIds, preservingDirty: standalone.dirtySpaceIds)
            spaceDataRevision &+= 1
        }
    }

    func mirrorSingleSpaceBundleFromHost(id: String) async {
        guard isPaired, let api else { return }
        if let bundle: TelosSpaceBundle = try? await api.request(path: "/api/spaces/\(id)", timeout: 10) {
            SpaceLocalStorage.saveMirroredBundle(bundle)
            spacesById[bundle.space.id] = bundle.space
            standalone.spacesById[bundle.space.id] = bundle.space
            spaceDataRevision &+= 1
        }
    }

    func loadSpaceBundle(id: String, preferNetwork: Bool = true) async -> TelosSpaceBundle? {
        if preferNetwork, isPaired, let api {
            if let remote: TelosSpaceBundle = try? await api.request(path: "/api/spaces/\(id)", timeout: 10) {
                SpaceLocalStorage.saveMirroredBundle(remote)
                spacesById[remote.space.id] = remote.space
                standalone.spacesById[remote.space.id] = remote.space
                return remote
            }
        }
        return SpaceLocalStorage.readBundle(id: id)
    }

    func updateSpaceData(
        id: String,
        data: [String: JSONValue],
        mode: String = "merge",
        summary: String? = nil,
        badge: String? = nil
    ) async -> TelosSpaceBundle? {
        if isPaired, let api {
            do {
                let updated: TelosSpaceBundle = try await api.request(
                    path: "/api/spaces/\(id)/data",
                    method: "PATCH",
                    body: UpdateSpaceDataPayload(data: data, mode: mode, summary: summary, badge: badge)
                )
                SpaceLocalStorage.saveMirroredBundle(updated)
                spacesById[updated.space.id] = updated.space
                standalone.spacesById[updated.space.id] = updated.space
                spaceDataRevision &+= 1
                return updated
            } catch {
                // Fall back to local offline update & mark dirty for reconnect merge
            }
        }
        if let updated = try? standalone.updateSpaceData(id: id, data: data, mode: mode, summary: summary, badge: badge) {
            spacesById[updated.space.id] = updated.space
            spaceDataRevision &+= 1
            return updated
        }
        return nil
    }

    func triggerSpaceAction(
        id: String,
        action: String = "refresh",
        payload: [String: JSONValue]? = nil
    ) async -> (ok: Bool, message: String) {
        refreshingSpaceIds.insert(id)
        if isPaired, let api {
            do {
                let resp: SpaceActionResponse = try await api.request(
                    path: "/api/spaces/\(id)/action",
                    method: "POST",
                    body: SpaceActionPayload(action: action, payload: payload),
                    timeout: 15
                )
                let msg = resp.message ?? "正在后台刷新数据…"
                showToast(level: "info", text: msg)
                // Auto-clear spinner fallback after 30s if WS event missed
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .seconds(30))
                    self?.refreshingSpaceIds.remove(id)
                }
                return (resp.ok, msg)
            } catch {
                refreshingSpaceIds.remove(id)
                handleAPIError(error)
                return (false, error.localizedDescription)
            }
        } else {
            // Standalone mode: silent background worker refresh without polluting main chat bubbles or space cards
            let spName = spacesById[id]?.name ?? id
            let started = standalone.runSpaceActionInBackground(spaceId: id, action: action, payload: payload)
            if started {
                showToast(level: "info", text: "正在后台刷新「\(spName)」…")
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .seconds(18))
                    self?.refreshingSpaceIds.remove(id)
                }
                return (true, "正在后台刷新「\(spName)」")
            }
            refreshingSpaceIds.remove(id)
            return (false, "请先在「设置 → 模型接口」配置可用模型密钥")
        }
    }

    func rollbackSpace(id: String, version: Int? = nil) async -> TelosSpaceBundle? {
        if isPaired, let api {
            do {
                let restored: TelosSpaceBundle = try await api.request(
                    path: "/api/spaces/\(id)/rollback",
                    method: "POST",
                    body: SpaceRollbackPayload(version: version)
                )
                SpaceLocalStorage.saveMirroredBundle(restored)
                spacesById[restored.space.id] = restored.space
                standalone.spacesById[restored.space.id] = restored.space
                spaceDataRevision &+= 1
                showToast(level: "info", text: "已回滚「\(restored.space.name)」至 v\(restored.space.version)")
                return restored
            } catch {
                handleAPIError(error)
                return nil
            }
        } else {
            do {
                let restored = try standalone.rollbackSpace(id: id, targetVersion: version)
                spacesById[restored.space.id] = restored.space
                spaceDataRevision &+= 1
                showToast(level: "info", text: "已回滚「\(restored.space.name)」至 v\(restored.space.version)")
                return restored
            } catch {
                showToast(level: "error", text: error.localizedDescription)
                return nil
            }
        }
    }

    func deleteSpace(id: String) async {
        let name = spacesById[id]?.name ?? "该空间"
        if isPaired, let api {
            do {
                try await api.requestVoid(path: "/api/spaces/\(id)", method: "DELETE")
                spacesById.removeValue(forKey: id)
                standalone.spacesById.removeValue(forKey: id)
                SpaceLocalStorage.deleteLocalSpace(id: id)
                spaceDataRevision &+= 1
                showToast(level: "info", text: "已删除空间：\(name)")
            } catch {
                handleAPIError(error)
            }
        } else {
            standalone.deleteSpace(id: id)
            spacesById.removeValue(forKey: id)
            spaceDataRevision &+= 1
            showToast(level: "info", text: "已删除空间：\(name)")
        }
    }

    /// Returns a strictly secret-free context dictionary for `window.telos.queryContext(scope)`.
    /// Never leaks plaintext API keys, vault secrets, envName, or secret-like fields.
    func querySanitizedSpaceContext(scope: String) async -> [String: Any] {
        let clean = scope.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let includeAll = clean.isEmpty || clean == "all"
        let secretKeyRegex = try? NSRegularExpression(
            pattern: "(secret|token|password|passwd|apikey|api_key|private_key|credential)",
            options: [.caseInsensitive]
        )

        var out: [String: Any] = [:]

        if includeAll || clean == "resources" {
            out["resources"] = orderedResources.map { r -> [String: Any] in
                var item: [String: Any] = [
                    "id": r.id,
                    "kind": r.kind,
                    "categoryLabel": r.kindLabel,
                    "name": r.name,
                    "description": r.description,
                    "tags": r.tags,
                    "online": r.online,
                    "updatedAt": r.updatedAt,
                ]
                if let icon = r.icon { item["icon"] = icon }
                if let fields = r.fields, r.kind != "api_key" {
                    var safeFields: [String: String] = [:]
                    for (k, v) in fields {
                        let range = NSRange(location: 0, length: k.utf16.count)
                        if secretKeyRegex?.firstMatch(in: k, range: range) != nil { continue }
                        safeFields[k] = v
                    }
                    if !safeFields.isEmpty { item["fields"] = safeFields }
                }
                return item
            }
        }

        if includeAll || clean == "tasks" {
            out["tasks"] = orderedTasks.map { t -> [String: Any] in
                [
                    "id": t.id,
                    "title": t.title,
                    "objective": t.objective,
                    "phase": t.phase,
                    "updatedAt": t.updatedAt,
                ]
            }
        }

        if includeAll || clean == "schedules" {
            out["schedules"] = orderedSchedules.map { sc -> [String: Any] in
                var item: [String: Any] = [
                    "id": sc.id,
                    "name": sc.name,
                    "cron": sc.cron,
                    "enabled": sc.enabled,
                    "lastStatus": sc.lastStatus,
                ]
                if let last = sc.lastRunAt { item["lastRunAt"] = last }
                if let next = sc.nextRunAt { item["nextRunAt"] = next }
                return item
            }
        }

        if includeAll || clean == "spaces" {
            out["spaces"] = orderedSpaces.map { sp -> [String: Any] in
                var item: [String: Any] = [
                    "id": sp.id,
                    "name": sp.name,
                    "description": sp.description,
                    "icon": sp.icon,
                    "version": sp.version,
                    "updatedAt": sp.updatedAt,
                    "dataUpdatedAt": sp.dataUpdatedAt,
                ]
                if let summary = sp.summary { item["summary"] = summary }
                if let badge = sp.badge { item["badge"] = badge }
                if let cron = sp.autoRefreshCron { item["autoRefreshCron"] = cron }
                return item
            }
        }

        return out
    }

    func performBrowserAction(_ input: LiveBrowserActionPayload) async {
        var payload = input
        payload.taskId = payload.taskId ?? liveBrowser?.taskId
        guard let api else { return }
        do {
            let state: LiveBrowserState = try await api.request(
                path: "/api/live/browser/action",
                method: "POST",
                body: payload
            )
            liveBrowser = state
        } catch {
            handleAPIError(error)
        }
    }
}
