import Foundation
import Observation
import UIKit

enum MainTab: String, CaseIterable, Identifiable {
    case chat
    case goals
    case capabilities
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

    // MARK: - Auxiliary Panels State

    var settings: SettingsState?
    var persona: PersonaSnapshot?
    var connectedDevices: [ConnectedClientView] = []
    var liveBrowser: LiveBrowserState?
    var showLiveBrowserSheet: Bool = false
    var showSessionDrawer: Bool = false
    var toast: ToastBanner?

    // MARK: - Private Runtime Handles

    private let defaults = UserDefaults.standard
    private let netWatchdog = NetworkWatchdog()
    private var wsSession: URLSession?
    private var wsTask: URLSessionWebSocketTask?
    private var pingTimerTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var cacheSaveTask: Task<Void, Never>?
    private var wsGeneration: Int = 0
    private var retryAttempt: Int = 0
    private var isShuttingDownWS: Bool = false

    private static let kSavedOrigin = "telos_server_url"
    private static let kSavedRoutes = "telos_routes_json"
    private static let kSavedNodeId = "telos_node_id"
    private static let kAutoConnect = "telos_autoconnect"
    private static let kAssistantName = "telos_assistant_name_native"

    init() {
        if let envTab = ProcessInfo.processInfo.environment["TELOS_INITIAL_TAB"],
           let parsedTab = MainTab(rawValue: envTab) {
            selectedTab = parsedTab
        }
        loadPersistedConnectionPrefs()
        hydrateFromDiskCache()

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

    // MARK: - Computed Projections

    var api: TelosAPIClient? {
        guard !activeOrigin.isEmpty else { return nil }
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

    var activeRunningRun: TelosRun? {
        guard let sid = activeSession?.id else { return nil }
        return runsById.values
            .filter { $0.sessionId == sid && $0.status == "running" }
            .sorted { $0.startedAt > $1.startedAt }
            .first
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

    // MARK: - Persistence & Instant Cache

    private func loadPersistedConnectionPrefs() {
        if let savedName = defaults.string(forKey: Self.kAssistantName), !savedName.isEmpty {
            assistantName = savedName
        }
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
                schedules: Array(self.schedulesById.values)
            )
            let snap = CachedSnapshot(
                state: wire,
                meta: self.meta,
                activeSessionId: self.activeSessionId,
                savedAt: Date().timeIntervalSince1970 * 1000
            )
            TelosDiskCache.save(snap)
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

    func onAppBecameActive() async {
        guard isPaired else { return }
        await reprobeAndSwitchIfBetter(forceReconnect: !wsConnected)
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
        stopWebSocket()
        isPaired = false
        wsConnected = false
        authLocked = false
        defaults.set(false, forKey: Self.kAutoConnect)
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

    func syncSettingsAndAuxiliaryQuietly() async {
        await syncLatestRoutesQuietly()
        await refreshSettings()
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
        self.wsTask = task
        task.resume()

        listenNextWSFrame(task: task, generation: gen)
        pingTimerTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(22))
                guard let self, !Task.isCancelled, self.wsGeneration == gen else { break }
                try? await task.send(.string("{\"t\":\"ping\"}"))
            }
        }
    }

    func stopWebSocket() {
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
                applyWireState(wire, meta: env.meta, persistToDisk: true)
            }
        case "event":
            if let ev = env.event {
                applyHarnessEvent(ev)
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

        sessions = wire.sessions.sorted { $0.updatedAt > $1.updatedAt }
        messagesById = Dictionary(uniqueKeysWithValues: wire.messages.map { ($0.id, $0) })
        toolsById = Dictionary(uniqueKeysWithValues: wire.tools.map { ($0.callId, $0) })
        tasksById = Dictionary(uniqueKeysWithValues: wire.tasks.map { ($0.id, $0) })
        resourcesById = Dictionary(uniqueKeysWithValues: wire.resources.map { ($0.id, $0) })
        runsById = Dictionary(uniqueKeysWithValues: wire.runs.map { ($0.id, $0) })
        approvalsById = Dictionary(uniqueKeysWithValues: wire.approvals.map { ($0.id, $0) })
        schedulesById = Dictionary(uniqueKeysWithValues: (wire.schedules ?? []).map { ($0.id, $0) })

        if let cur = activeSessionId, sessions.contains(where: { $0.id == cur }) {
            // keep current session
        } else {
            activeSessionId = mainSession?.id ?? sessions.first?.id
        }

        if persistToDisk {
            scheduleDiskCacheSave()
        }
    }

    private func applyHarnessEvent(_ ev: RawHarnessEvent) {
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
        case "message.delta":
            if case .object(let obj) = ev.payload,
               case .string(let mid) = obj["messageId"],
               case .string(let delta) = obj["delta"],
               var existing = messagesById[mid] {
                existing.text += delta
                messagesById[mid] = existing
            }
        case "tool.started", "tool.finished":
            if let tool = try? dec.decode(ToolCallRecord.self, from: payloadData) {
                toolsById[tool.callId] = tool
            }
        case "task.upsert":
            if let task = try? dec.decode(TelosTask.self, from: payloadData) {
                tasksById[task.id] = task
                scheduleDiskCacheSave()
            }
        case "resource.upsert":
            if let res = try? dec.decode(TelosResource.self, from: payloadData) {
                resourcesById[res.id] = res
            }
        case "resource.removed":
            if case .object(let obj) = ev.payload, case .string(let id) = obj["id"] {
                resourcesById.removeValue(forKey: id)
            }
        case "run.started", "run.finished":
            if let run = try? dec.decode(TelosRun.self, from: payloadData) {
                runsById[run.id] = run
                if ev.type == "run.finished" { scheduleDiskCacheSave() }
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
        case "persona.updated":
            if case .object(let obj) = ev.payload,
               case .string(let name) = obj["assistantName"] {
                let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty {
                    assistantName = clean
                    defaults.set(clean, forKey: Self.kAssistantName)
                }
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
        scheduleDiskCacheSave()
    }

    func createNewSession(title: String = "新对话") async {
        guard let api else { return }
        struct Body: Encodable { let title: String }
        do {
            let created: TelosSession = try await api.request(
                path: "/api/sessions",
                method: "POST",
                body: Body(title: title)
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
        guard let api else { return false }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !drafts.isEmpty else { return false }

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
        guard let api, let run = activeRunningRun else { return }
        do {
            try await api.requestVoid(path: "/api/runs/\(run.id)/cancel", method: "POST")
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        } catch {
            handleAPIError(error)
        }
    }

    func resolveApproval(_ approval: TelosApproval, approved: Bool) async {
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

    func createTask(title: String, objective: String) async -> Bool {
        guard let api else { return false }
        struct Body: Encodable {
            let title: String
            let objective: String
            let sessionId: String?
        }
        do {
            let created: TelosTask = try await api.request(
                path: "/api/tasks",
                method: "POST",
                body: Body(title: title, objective: objective, sessionId: activeSession?.id)
            )
            tasksById[created.id] = created
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func updateTaskPhase(_ task: TelosTask, phase: String) async {
        guard let api else { return }
        struct Body: Encodable { let phase: String }
        do {
            let updated: TelosTask = try await api.request(
                path: "/api/tasks/\(task.id)",
                method: "PATCH",
                body: Body(phase: phase)
            )
            tasksById[updated.id] = updated
        } catch {
            handleAPIError(error)
        }
    }

    func createSchedule(name: String, prompt: String, cron: String, budgetPreset: BudgetPreset?) async -> Bool {
        guard let api else { return false }
        struct Body: Encodable {
            let name: String
            let prompt: String
            let cron: String
            let enabled: Bool
            let budgetPreset: BudgetPreset?
        }
        do {
            let created: TelosSchedule = try await api.request(
                path: "/api/schedules",
                method: "POST",
                body: Body(name: name, prompt: prompt, cron: cron, enabled: true, budgetPreset: budgetPreset)
            )
            schedulesById[created.id] = created
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func toggleSchedule(_ schedule: TelosSchedule, enabled: Bool) async {
        guard let api else { return }
        struct Body: Encodable { let enabled: Bool }
        do {
            let updated: TelosSchedule = try await api.request(
                path: "/api/schedules/\(schedule.id)",
                method: "PATCH",
                body: Body(enabled: enabled)
            )
            schedulesById[updated.id] = updated
        } catch {
            handleAPIError(error)
        }
    }

    func runScheduleNow(_ schedule: TelosSchedule) async {
        guard let api else { return }
        do {
            try await api.requestVoid(path: "/api/schedules/\(schedule.id)/run", method: "POST")
            showToast(level: "info", text: "已触发定时任务：\(schedule.name)")
        } catch {
            handleAPIError(error)
        }
    }

    func deleteSchedule(_ schedule: TelosSchedule) async {
        guard let api else { return }
        do {
            try await api.requestVoid(path: "/api/schedules/\(schedule.id)", method: "DELETE")
            schedulesById.removeValue(forKey: schedule.id)
        } catch {
            handleAPIError(error)
        }
    }

    // MARK: - Resources & Persona

    func patchResource(_ resource: TelosResource, online: Bool? = nil, needsApproval: Bool? = nil) async {
        guard let api else { return }
        struct Body: Encodable {
            let online: Bool?
            let needsApproval: Bool?
        }
        do {
            let updated: TelosResource = try await api.request(
                path: "/api/resources/\(resource.id)",
                method: "PATCH",
                body: Body(online: online, needsApproval: needsApproval)
            )
            resourcesById[updated.id] = updated
        } catch {
            handleAPIError(error)
        }
    }

    func refreshPersona() async {
        guard let api else { return }
        do {
            persona = try await api.request(path: "/api/persona")
            if let name = persona?.assistantName, !name.isEmpty {
                assistantName = name
            }
        } catch {
            handleAPIError(error)
        }
    }

    func savePersonaTarget(target: String, content: String) async -> Bool {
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
            showToast(level: "info", text: "已保存档案")
            return true
        } catch {
            handleAPIError(error)
            return false
        }
    }

    func updateAssistantName(_ name: String) async -> Bool {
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
        guard let api else { return }
        let encoded = target.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? target
        do {
            let snap: PersonaSnapshot = try await api.request(path: "/api/persona?target=\(encoded)", method: "DELETE")
            persona = snap
        } catch {
            handleAPIError(error)
        }
    }

    // MARK: - Settings, Models, Devices & Live Browser

    func refreshSettings() async {
        guard let api else { return }
        do {
            let s: SettingsState = try await api.request(path: "/api/settings")
            settings = s
        } catch {
            // silent when called in background
        }
    }

    func applySettingsPatch(_ patch: SettingsPatch) async -> Bool {
        guard let api else { return false }
        do {
            let next: SettingsState = try await api.request(path: "/api/settings", method: "POST", body: patch)
            settings = next
            if var m = meta {
                m.budgetPreset = next.budgetPreset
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

    func performBrowserAction(_ payload: LiveBrowserActionPayload) async {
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
