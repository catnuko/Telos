import SwiftUI
import UserNotifications
import UIKit

struct NoticePreferences: Codable, Equatable {
    var enabled = false
    var main = true
    var side = true
    var reports = true
    var failures = true
    var approvals = true
    var sound = true
    var badge = true
    var preview = false
    var quiet = false
    var start = 22
    var end = 8
    var muted: Set<String> = []
    var due: Set<String> = []

    func silent(_ date: Date) -> Bool {
        let h = Calendar.current.component(.hour, from: date)
        return quiet && (start < end ? (start..<end).contains(h) : h >= start || h < end)
    }
}

struct ReminderRule: Codable, Identifiable, Equatable {
    var id = "local-" + UUID().uuidString.lowercased()
    var title: String
    var time: Date
    var cadence: String
    var enabled = true
    var zone = TimeZone.current.identifier

    var components: DateComponents {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: zone) ?? .current
        var parts = calendar.dateComponents([.hour, .minute], from: time)
        parts.timeZone = calendar.timeZone
        if cadence == "weekly" { parts.weekday = calendar.component(.weekday, from: time) }
        if cadence == "once" {
            parts.year = calendar.component(.year, from: time)
            parts.month = calendar.component(.month, from: time)
            parts.day = calendar.component(.day, from: time)
        }
        parts.second = 0
        return parts
    }

    func next(after date: Date = Date()) -> Date? {
        guard enabled else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = components.timeZone ?? .current
        if cadence == "once" {
            guard let d = calendar.date(from: components), d > date else { return nil }
            return d
        }
        return calendar.nextDate(after: date, matching: components, matchingPolicy: .nextTime)
    }

    var cron: String {
        let p = components
        return "\(p.minute!) \(p.hour!) * * " + (cadence == "weekly" ? String(p.weekday! - 1) : "*")
    }
}

struct ScheduleChange: Codable, Identifiable {
    let id: String
    let node: String
    var action: String
    var name: String
    var prompt: String
    var cron: String
    var enabled: Bool
    var revision = UUID()
}

struct NoticeSnapshot: Decodable {
    var read: [String: Int]
    var configured: Bool
    var registered: Bool
    var zone: String
    var upcoming: [String: [Double]]
    var problem: String?
}

private struct Subscription: Encodable {
    let token: String?
    let preferences: NoticePreferences
    let zone: String
    let topic: String
    let environment: String
    let read: [String: Int]
}

@MainActor @Observable
final class TelosNotices {
    static let shared = TelosNotices()
    private let center = UNUserNotificationCenter.current()
    private weak var store: TelosStore?
    private let defaults = UserDefaults.standard
    private let file = StandalonePersonaDisk.baseDir.appendingPathComponent("reminders.json")
    private struct LocalData: Codable {
        var rules: [ReminderRule] = []
        var changes: [ScheduleChange] = []
    }
    private var data = LocalData()
    var rules: [ReminderRule] { data.rules }
    var changes: [ScheduleChange] { data.changes.filter { $0.node == node } }
    var prefs = NoticePreferences() {
        didSet {
            guard prefs != oldValue else { return }
            defaults.set(try? JSONEncoder().encode(prefs), forKey: "telos.notice.prefs")
            updateBadge()
            rebuild()
            sync()
        }
    }
    var permission: UNAuthorizationStatus = .notDetermined
    var status = "未连接主机"
    var error: String?
    var feedback: String?
    var registered = Set<String>()
    var coverage: [String: Date] = [:]
    var unread: [String: Int] = [:]
    var hostZone = ""
    var pendingSchedule: String?
    var targetMessage: String?
    var editing: ReminderRule?
    var active = false
    private var token: String?
    private var remoteFailure: String?
    private var snapshot: NoticeSnapshot?
    private var cursors: [String: Int] = [:]
    private var loadedScope = ""
    private var syncTask: Task<Void, Never>?
    private var rebuildTask: Task<Void, Never>?
    private var batchTask: Task<Void, Never>?
    private var flushAgain = false
    private var queuedTap: [String: String]?
    private var node: String { store?.savedNodeId.nonEmptyValue ?? store?.activeOrigin ?? "" }
    private var scope: String { store?.isPaired == true ? node : "local" }
    private var allowed: Bool { permission == .authorized || permission == .provisional || permission == .ephemeral }
    var permitted: Bool { prefs.enabled && allowed }

    init() {
        if let bytes = defaults.data(forKey: "telos.notice.prefs"),
           let value = try? JSONDecoder().decode(NoticePreferences.self, from: bytes) { prefs = value }
        if let bytes = try? Data(contentsOf: file),
           let value = try? JSONDecoder().decode(LocalData.self, from: bytes) { data = value }
    }

    func attach(_ store: TelosStore) {
        self.store = store
        active = UIApplication.shared.applicationState == .active
        refresh()
    }

    private func persist(_ next: LocalData) -> Bool {
        do {
            try JSONEncoder().encode(next).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            data = next
            return true
        } catch {
            self.error = "未能保存提醒，请检查手机存储空间。"
            return false
        }
    }

    func refresh() {
        Task {
            permission = await center.notificationSettings().authorizationStatus
            #if TELOS_APNS
            if permitted { UIApplication.shared.registerForRemoteNotifications() }
            #else
            remoteFailure = "此版本仅支持本机通知"
            #endif
            updateBadge()
            recompute()
            rebuild()
            sync()
            route()
        }
    }

    func enable() async {
        do {
            let ok = try await center.requestAuthorization(options: [.alert, .badge, .sound])
            permission = await center.notificationSettings().authorizationStatus
            prefs.enabled = ok
            if ok { error = nil; refresh() }
            else { error = "请在系统设置中允许 Telos 发送通知。" }
        } catch { self.error = error.localizedDescription }
    }

    func receivedToken(_ data: Data) {
        let next = data.map { String(format: "%02x", $0) }.joined()
        if token == next { return }
        token = next
        remoteFailure = nil
        sync()
    }

    func registrationFailed() {
        remoteFailure = "此版本未能注册 Apple 推送，请检查推送签名与网络。"
        token = nil
        sync()
    }

    func test() async {
        if !permitted { await enable() }
        guard permitted else { return }
        let content = UNMutableNotificationContent()
        content.title = "Telos"
        content.body = "本机提醒已就绪"
        if prefs.sound && !prefs.silent(Date()) { content.sound = .default }
        do {
            try await center.add(UNNotificationRequest(identifier: "telos.test", content: content,
                trigger: UNTimeIntervalNotificationTrigger(timeInterval: 8, repeats: false)))
            feedback = "请在 8 秒内锁屏或切到其他应用，前台不弹横幅。"
        } catch { self.error = error.localizedDescription }
    }

    @discardableResult
    func save(_ rule: ReminderRule) -> Bool {
        var next = data
        next.rules.removeAll { $0.id == rule.id }
        next.rules.append(rule)
        guard persist(next) else { return false }
        rebuild()
        return true
    }

    func remove(_ id: String) {
        var next = data
        next.rules.removeAll { $0.id == id }
        if persist(next) {
            center.removeDeliveredNotifications(withIdentifiers: ["telos.due." + id])
            rebuild()
        }
    }

    func rebuild() {
        rebuildTask?.cancel()
        rebuildTask = Task {
            try? await Task.sleep(for: .milliseconds(120))
            guard !Task.isCancelled else { return }
            await reconcile()
        }
    }

    func waitForRegistration() async { await rebuildTask?.value }

    private func reconcile() async {
        let old = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix("telos.due.") }
        guard !Task.isCancelled else { return }
        var requests: [(Date, String, UNNotificationRequest)] = []
        func add(_ id: String, _ title: String, _ date: Date, _ parts: DateComponents, _ repeats: Bool, _ local: Bool) {
            let content = UNMutableNotificationContent()
            content.title = "Telos"
            content.body = prefs.preview ? String(title.prefix(100)) : (local ? "你有一条到点提醒" : "定时任务已到计划时间")
            content.userInfo = ["kind": local ? "reminder" : "due", "schedule": id, "node": local ? "" : node]
            if prefs.sound && !prefs.silent(date) { content.sound = .default }
            let key = "telos.due." + id + (local ? "" : "." + String(Int(date.timeIntervalSince1970)))
            let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: repeats)
            requests.append((date, id, UNNotificationRequest(identifier: key, content: content, trigger: trigger)))
        }
        if permitted {
            for rule in rules {
                if let date = rule.next() { add(rule.id, rule.title, date, rule.components, rule.cadence != "once", true) }
            }
            if let store, store.isPaired {
                for sc in store.orderedSchedules where sc.enabled && prefs.due.contains(sc.id) {
                    let upcoming = snapshot?.upcoming[sc.id] ?? []
                    let dates = upcoming.first == sc.nextRunAt ? upcoming : [sc.nextRunAt].compactMap { $0 }
                    for ms in dates {
                        let date = Date(timeIntervalSince1970: ms / 1000)
                        guard date > Date() else { continue }
                        var c = Calendar(identifier: .gregorian)
                        c.timeZone = TimeZone(secondsFromGMT: 0)!
                        let fields = c.dateComponents([.year, .month, .day, .hour, .minute, .second, .timeZone], from: date)
                        add(sc.id, sc.name, date, fields, false, false)
                    }
                }
            }
        }
        requests.sort { $0.0 < $1.0 }
        let selected = requests.prefix(56)
        let keys = Set(selected.map { $0.2.identifier })
        center.removePendingNotificationRequests(withIdentifiers: old.filter { !keys.contains($0) })
        if !permitted { center.removePendingNotificationRequests(withIdentifiers: ["telos.test"]) }
        var ids = Set<String>()
        var ends: [String: Date] = [:]
        for (date, id, req) in selected {
            guard !Task.isCancelled else { return }
            do {
                try await center.add(req)
                ids.insert(id)
                ends[id] = date
            } catch { self.error = "部分通知未能登记，请检查权限。" }
        }
        guard !Task.isCancelled else { return }
        registered = ids
        coverage = ends
        if requests.count > selected.count { error = "提醒较多，已优先登记最近的 56 项。打开应用可续排。" }
    }

    // A pending edit is scoped to one host. Do not replay it on another pairing.
    func enqueue(_ change: ScheduleChange) -> Bool {
        guard !node.isEmpty, store?.isPaired == true else { return false }
        var next = data
        next.changes.removeAll { $0.node == node && $0.id == change.id }
        next.changes.append(change)
        guard persist(next) else { return false }
        flush()
        return true
    }

    func submit(name: String, prompt: String, cron: String) -> Bool {
        enqueue(ScheduleChange(id: "sch-ios-" + UUID().uuidString.lowercased(), node: node, action: "create",
            name: name, prompt: prompt, cron: cron, enabled: true))
    }

    func edit(_ sc: TelosSchedule, enabled: Bool? = nil) {
        _ = enqueue(ScheduleChange(id: sc.id, node: node, action: enabled == nil ? "delete" : "toggle",
            name: sc.name, prompt: sc.prompt, cron: sc.cron, enabled: enabled ?? false))
        if enabled == nil { prefs.due.remove(sc.id) }
    }

    func cancelChange(_ change: ScheduleChange) {
        var next = data
        next.changes.removeAll { $0.revision == change.revision }
        if persist(next), change.action == "create" {
            var deletion = change
            deletion.action = "delete"
            deletion.revision = UUID()
            _ = enqueue(deletion)
        }
    }

    func flush() {
        guard batchTask == nil else { flushAgain = true; return }
        guard let store, let api = store.api, !store.authLocked, !changes.isEmpty else { return }
        batchTask = Task {
            defer {
                batchTask = nil
                if flushAgain { flushAgain = false; flush() }
            }
            for item in changes {
                guard !Task.isCancelled, item.node == node, store.isPaired, data.changes.contains(where: { $0.revision == item.revision }) else { continue }
                do {
                    let path = "/api/schedules/" + item.id
                    var result: TelosSchedule?
                    if item.action == "delete" {
                        do { try await api.requestVoid(path: path, method: "DELETE") }
                        catch TelosAPIError.serverError(let status, _) where status == 404 { }
                    } else if item.action == "create" {
                        result = try await api.request(path: "/api/schedules/mobile", method: "POST", body: item)
                    } else {
                        result = try await api.request(path: path, method: "PATCH", body: ["enabled": item.enabled])
                    }
                    guard store.isPaired, node == item.node else { return }
                    store.schedulesById[item.id] = result
                    var next = data
                    next.changes.removeAll { $0.revision == item.revision }
                    _ = persist(next)
                    sync()
                } catch { self.error = "主机未确认「\(item.name)」，更改仍在等待同步。\(error.localizedDescription)" }
            }
        }
    }

    func sync() {
        syncTask?.cancel()
        syncTask = Task {
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            await sendPreferences()
        }
    }

    func unlink() {
        syncTask?.cancel()
        batchTask?.cancel()
        if let api = store?.api {
            Task { try? await api.requestVoid(path: "/api/notifications", method: "DELETE", timeout: 6) }
        }
        snapshot = nil
        hostZone = ""
        status = "未连接主机"
        center.removeAllDeliveredNotifications()
        rebuild()
    }

    private func sendPreferences() async {
        guard let store, let api = store.api, !store.authLocked else {
            status = "未连接主机"
            return
        }
        let host = node
        var effective = prefs
        effective.enabled = permitted
        #if DEBUG
        let environment = "sandbox"
        #else
        let environment = "production"
        #endif
        let body = Subscription(token: permitted ? token : nil, preferences: effective, zone: TimeZone.current.identifier,
            topic: Bundle.main.bundleIdentifier ?? "", environment: environment, read: cursors)
        do {
            let response: NoticeSnapshot = try await api.request(path: "/api/notifications", method: "POST", body: body, timeout: 8)
            guard !Task.isCancelled, store.isPaired, host == node else { return }
            snapshot = response
            hostZone = response.zone
            if !permitted { status = "通知未开启" }
            else if let remoteFailure { status = remoteFailure }
            else if !response.configured { status = "主机未配置 APNs" }
            else if let issue = response.problem { status = issue }
            else { status = response.registered ? "已登记设备" : "等待 Apple 推送注册" }
            for (sid, seq) in response.read { acceptRead(sid, seq) }
            recompute()
            rebuild()
        } catch {
            if !Task.isCancelled { status = "主机推送未连接，请检查配对和服务版本。" }
        }
    }

    func acceptRead(_ session: String, _ seq: Int) {
        guard seq > (cursors[session] ?? 0) else { return }
        clearDelivered(session)
        cursors[session] = seq
        defaults.set(cursors, forKey: "telos.read." + scope)
    }

    func recompute() {
        guard let store else { return }
        if loadedScope != scope {
            loadedScope = scope
            cursors = defaults.dictionary(forKey: "telos.read." + scope) as? [String:Int] ?? [:]
            snapshot = nil
        }
        let visible = active && store.selectedTab == .chat && !store.authLocked && !store.showSessionDrawer &&
            !store.showAssistantProfileSheet && !store.showLiveBrowserSheet ? store.activeSession?.id : nil
        var counts: [String:Int] = [:]
        var latest = 0
        for m in store.messagesById.values where m.role == "assistant" && m.intermediate != true && !m.text.isEmpty {
            if let id = m.runId, store.runsById[id]?.status == "running" { continue }
            if m.sessionId == visible { latest = max(latest, m.seq) }
            else if m.seq > (cursors[m.sessionId] ?? 0) { counts[m.sessionId, default: 0] += 1 }
        }
        if let visible, latest > (cursors[visible] ?? 0) {
            acceptRead(visible, latest)
            sync()
        }
        if unread != counts { unread = counts; updateBadge() }
    }

    private func clearDelivered(_ session: String) {
        Task {
            let all = await center.deliveredNotifications()
            let keys = all.filter { $0.request.content.userInfo["session"] as? String == session }.map { $0.request.identifier }
            center.removeDeliveredNotifications(withIdentifiers: keys)
        }
    }

    func updateBadge() {
        let n = permitted && prefs.badge ? unread.values.reduce(0, +) + (store?.pendingApprovals.count ?? 0) : 0
        Task { try? await center.setBadgeCount(n) }
    }

    func standaloneEvent(session: String, message: String?, approval: String? = nil) {
        guard let store, !store.isPaired, permitted, !active else { return }
        let isMain = store.mainSession?.id == session
        guard approval != nil ? prefs.approvals : ((isMain ? prefs.main : prefs.side) && !prefs.muted.contains(session)) else { return }
        let c = UNMutableNotificationContent()
        c.title = "Telos"
        c.body = approval != nil ? "有一项操作需要你审批" : "你有一条新回复"
        if let message, prefs.preview, let text = store.messagesById[message]?.text { c.body = String(text.prefix(100)) }
        c.userInfo = ["kind": approval != nil ? "approval" : "reply", "session": session,
                      "message": message ?? "", "approval": approval ?? "", "node": "local"]
        if prefs.sound && !prefs.silent(Date()) { c.sound = .default }
        Task { try? await center.add(UNNotificationRequest(identifier: "telos.event." + (approval ?? message ?? session), content: c, trigger: nil)) }
    }

    func tap(_ info: [String:String]) {
        queuedTap = info
        route()
    }

    func route() {
        guard let store, !store.authLocked, let info = queuedTap else { return }
        if let source = info["node"], !source.isEmpty, source != scope {
            if store.isPaired && store.savedNodeId.isEmpty { return }
            queuedTap = nil
            return
        }
        if let id = info["schedule"], info["kind"] == "reminder" || info["kind"] == "due" {
            guard rules.contains(where: { $0.id == id }) || store.schedulesById[id] != nil else { return }
            pendingSchedule = id
            store.showAssistantProfileSheet = false
            store.showLiveBrowserSheet = false
            store.selectedTab = .goals
        } else if let sid = info["session"] {
            guard store.sessions.contains(where: { $0.id == sid }) else { return }
            if let id = info["message"], !id.isEmpty, store.messagesById[id] == nil { return }
            store.showAssistantProfileSheet = false
            store.showLiveBrowserSheet = false
            store.selectedTab = .chat
            store.selectSession(sid)
            if let id = info["approval"], store.approvalsById[id]?.status == "pending" {
                targetMessage = "approval-" + id
            } else { targetMessage = info["message"] }
        }
        queuedTap = nil
    }
}

private extension String {
    var nonEmptyValue: String? { isEmpty ? nil : self }
}

final class TelosAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken data: Data) {
        TelosNotices.shared.receivedToken(data)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        TelosNotices.shared.registrationFailed()
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [] }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let raw = response.notification.request.content.userInfo
        var info = [String:String]()
        for (key, value) in raw {
            if let k = key as? String, let v = value as? String { info[k] = v }
        }
        await TelosNotices.shared.tap(info)
    }
}

struct NoticeSettingsView: View {
    let store: TelosStore
    @Bindable private var notices = TelosNotices.shared
    @State private var newRule = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        Form {
            Section {
                Toggle("允许通知", isOn: Binding(get: { notices.permitted }, set: { on in
                    if on { Task { await notices.enable() } } else { notices.prefs.enabled = false }
                }))
                if notices.permission == .denied {
                    Button("前往 iOS 系统设置") { openURL(URL(string: UIApplication.openSettingsURLString)!) }
                }
                LabeledContent("本机提醒", value: notices.permitted ? "已就绪" : "未开启")
                LabeledContent("主机推送", value: notices.status)
                Button("发送本机测试通知") { Task { await notices.test() } }
                if let feedback = notices.feedback { Text(feedback).font(.footnote) }
                if let error = notices.error { Text(error).foregroundStyle(.orange).font(.footnote) }
            } footer: {
                Text("正在使用 Telos 时不弹横幅。锁屏通知还受 iOS 专注模式和系统设置影响。")
                #if !TELOS_APNS
                Text("免费签名版支持本机提醒。要接收电脑发来的消息，用 Safari 打开 HTTPS 版 Telos，添加到主屏幕，再从主屏幕打开并在网页设置中开启通知。")
                #endif
            }
            Section("本机提醒") {
                Button { newRule = true } label: { Label("添加提醒", systemImage: "plus.circle") }
                ReminderRows()
            }
            Section("通知内容") {
                Toggle("主聊新回复", isOn: $notices.prefs.main)
                Toggle("旁聊新回复", isOn: $notices.prefs.side)
                Toggle("定时任务完成", isOn: $notices.prefs.reports)
                Toggle("定时任务失败", isOn: $notices.prefs.failures)
                Toggle("待审批操作", isOn: $notices.prefs.approvals)
                if !store.sideSessions.isEmpty {
                    NavigationLink("单独设置旁聊") {
                        List(store.sideSessions) { session in
                            Toggle(session.title, isOn: Binding(get: { !notices.prefs.muted.contains(session.id) }, set: { on in
                                if on { notices.prefs.muted.remove(session.id) } else { notices.prefs.muted.insert(session.id) }
                            }))
                        }.navigationTitle("旁聊通知")
                    }
                }
            }
            Section {
                Toggle("声音", isOn: $notices.prefs.sound)
                Toggle("应用角标", isOn: $notices.prefs.badge)
                Toggle("显示内容预览", isOn: $notices.prefs.preview)
                Toggle("定时静音", isOn: $notices.prefs.quiet)
                if notices.prefs.quiet {
                    Picker("开始", selection: $notices.prefs.start) { ForEach(0..<24, id: \.self) { Text("\($0) 时").tag($0) } }
                    Picker("结束", selection: $notices.prefs.end) { ForEach(0..<24, id: \.self) { Text("\($0) 时").tag($0) } }
                }
            } footer: {
                Text("静音时段只关闭声音。开启预览后，消息摘要可能显示在锁屏上并经 Apple 推送服务传递。审批内容始终隐藏。")
            }
        }
        .navigationTitle("通知")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { notices.refresh() }
        .sheet(isPresented: $newRule) { ReminderEditor(store: store) }
        .sheet(item: Binding(
            get: { store.selectedTab == .settings ? notices.editing : nil },
            set: { notices.editing = $0 }
        )) { rule in ReminderEditor(store: store, existing: rule) }
    }
}

struct ReminderRows: View {
    private var notices: TelosNotices { .shared }
    var body: some View {
        ForEach(notices.rules) { rule in
            HStack {
                Button { notices.editing = rule } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(rule.title).foregroundStyle(.primary)
                        if let date = rule.next() {
                            Text(date.formatted(date: .abbreviated, time: .shortened))
                            Text(notices.registered.contains(rule.id) ? "本机 · 已登记" : "本机 · 尚未登记，请检查通知权限")
                        } else { Text(rule.enabled ? "已到期" : "已暂停") }
                    }
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }.buttonStyle(.plain)
                Toggle("启用", isOn: Binding(get: { rule.enabled }, set: { on in
                    var changed = rule
                    changed.enabled = on
                    notices.save(changed)
                    if on && !notices.permitted { Task { await notices.enable() } }
                })).labelsHidden().disabled(rule.cadence == "once" && rule.time < Date())
            }
        }
    }
}

struct ReminderEditor: View {
    let store: TelosStore
    let existing: ReminderRule?
    @State private var rule: ReminderRule
    @State private var host = false
    @State private var prompt = ""
    @State private var failure: String?
    @Environment(\.dismiss) private var dismiss

    init(store: TelosStore, existing: ReminderRule? = nil) {
        self.store = store
        self.existing = existing
        _rule = State(initialValue: existing ?? ReminderRule(title: "", time: Date().addingTimeInterval(600), cadence: "once"))
    }

    var body: some View {
        NavigationStack {
            Form {
                if existing == nil && store.isPaired {
                    Picker("类型", selection: $host) {
                        Text("本机提醒").tag(false)
                        Text("电脑执行").tag(true)
                    }.pickerStyle(.segmented)
                    .onChange(of: host) { _, on in if on && rule.cadence == "once" { rule.cadence = "daily" } }
                }
                Section {
                    TextField("名称", text: $rule.title)
                    if host { TextField("让助手执行什么？", text: $prompt, axis: .vertical) }
                    Picker("重复", selection: $rule.cadence) {
                        if !host { Text("仅一次").tag("once") }
                        Text("每天").tag("daily")
                        Text("每周").tag("weekly")
                    }
                    DatePicker(rule.cadence == "weekly" ? "选择星期与时间" : "时间", selection: $rule.time,
                               displayedComponents: rule.cadence == "daily" ? [.hourAndMinute] : [.date, .hourAndMinute])
                } footer: {
                    Text(host ? "按电脑时区执行，主机确认后生效。电脑须保持在线。"
                         : "按 \(TimeZone.current.identifier) 提醒，不会在后台运行 AI。关闭预览时通知会隐藏名称。")
                }
                if let failure { Text(failure).foregroundStyle(.orange) }
                if existing != nil {
                    Button("删除提醒", role: .destructive) {
                        TelosNotices.shared.remove(rule.id)
                        dismiss()
                    }
                }
            }
            .navigationTitle(existing == nil ? "新建" : "编辑本机提醒")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        rule.title = rule.title.trimmingCharacters(in: .whitespacesAndNewlines)
                        rule.zone = TimeZone.current.identifier
                        rule.enabled = true
                        guard rule.next() != nil else { failure = "请选择未来的时间"; return }
                        let notices = TelosNotices.shared
                        if host {
                            if notices.submit(name: rule.title, prompt: prompt, cron: rule.cron) { dismiss() }
                            else { failure = "无法保存，请检查主机连接。" }
                        } else {
                            Task {
                                if !notices.permitted { await notices.enable() }
                                guard notices.save(rule) else { failure = notices.error; return }
                                dismiss()
                            }
                        }
                    }
                    .disabled(rule.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                              (host && prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                }
            }
        }
    }
}
