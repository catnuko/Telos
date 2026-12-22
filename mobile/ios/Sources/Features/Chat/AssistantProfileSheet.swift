import PhotosUI
import SwiftUI
import UIKit

struct AssistantProfileSheet: View {
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @Namespace private var tabNamespace

    @State private var selectedTab: HubTab = .activities
    @State private var showPairQRSheet: Bool = false
    @State private var showRenameAlert: Bool = false
    @State private var nicknameDraft: String = ""
    @State private var showAvatarPhotoPicker: Bool = false
    @State private var selectedAvatarPhoto: PhotosPickerItem?
    @State private var selectedActivity: ActivityEntry?
    @State private var selectedSchedule: TelosSchedule?
    @State private var showFullBrowserSheet: Bool = false
    @State private var editingDoc: EditablePersonaDoc?
    @State private var browserPreviewImage: UIImage?
    @State private var quickBrowserURL: String = ""

    enum HubTab: String, CaseIterable, Identifiable {
        case activities
        case approvals
        case browser
        case schedules
        case memory

        var id: String { rawValue }

        var title: String {
            switch self {
            case .activities: return "处理的事情"
            case .approvals: return "审批的记录"
            case .browser: return "浏览器界面"
            case .schedules: return "定时任务"
            case .memory: return "助手的记忆"
            }
        }

        var iconName: String {
            switch self {
            case .activities: return "list.bullet"
            case .approvals: return "checkmark.shield"
            case .browser: return "display"
            case .schedules: return "clock"
            case .memory: return "touchid"
            }
        }
    }

    struct EditablePersonaDoc: Identifiable {
        let id: String
        let target: String
        let title: String
        let initialContent: String
    }

    var body: some View {
        ZStack {
            LiquidAmbientBackdrop()

            VStack(spacing: 0) {
                heroHeaderSection

                capsuleTabBar
                    .padding(.horizontal, 18)
                    .padding(.top, 18)
                    .padding(.bottom, 10)

                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        switch selectedTab {
                        case .activities:
                            activitiesContent
                        case .approvals:
                            approvalsContent
                        case .browser:
                            if !store.isPaired {
                                HStack(spacing: 8) {
                                    Image(systemName: "iphone")
                                        .foregroundStyle(.secondary)
                                    Text("当前为仅手机本机模式：电脑桌面浏览器需在连上电脑后使用；纯手机模式下助手仍可直接抓取并阅读公开网页。")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .telosGlassCard(cornerRadius: 14)
                            }
                            browserContent
                        case .schedules:
                            if !store.isPaired {
                                HStack(spacing: 8) {
                                    Image(systemName: "clock.badge.exclamationmark")
                                        .foregroundStyle(.orange)
                                    Text("当前为仅手机本机模式：已完整保留定时任务记录，后台自动唤醒将在重连电脑后继续生效（也可手动点立即运行）。")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .telosGlassCard(cornerRadius: 14)
                            }
                            schedulesContent
                        case .memory:
                            memoryContent
                        }
                    }
                    .padding(.horizontal, 18)
                    .padding(.top, 8)
                    .padding(.bottom, 36)
                }
            }
        }
        .onAppear {
            if let initial = HubTab(rawValue: store.assistantProfileInitialTab) {
                selectedTab = initial
            }
        }
        .task {
            if store.persona == nil {
                await store.refreshPersona()
            }
            if let api = store.api,
               let latestBrowser: LiveBrowserState = try? await api.request(path: "/api/live/browser", timeout: 5) {
                store.liveBrowser = latestBrowser
            }
        }
        .task(id: store.liveBrowser?.frameSeq ?? -1) {
            guard selectedTab == .browser,
                  store.liveBrowser?.active == true,
                  let api = store.api else { return }
            let seq = store.liveBrowser?.frameSeq ?? 0
            if let data = try? await api.fetchAuthorizedData(pathOrURL: "/api/live/browser/frame?seq=\(seq)", timeout: 8),
               let img = UIImage(data: data) {
                browserPreviewImage = img
            }
        }
        .onChange(of: selectedTab) { _, next in
            if next == .browser, store.liveBrowser?.active == true, let api = store.api {
                Task {
                    let seq = store.liveBrowser?.frameSeq ?? 0
                    if let data = try? await api.fetchAuthorizedData(pathOrURL: "/api/live/browser/frame?seq=\(seq)", timeout: 8),
                       let img = UIImage(data: data) {
                        browserPreviewImage = img
                    }
                }
            }
        }
        .photosPicker(
            isPresented: $showAvatarPhotoPicker,
            selection: $selectedAvatarPhoto,
            matching: .images
        )
        .onChange(of: selectedAvatarPhoto) { _, newItem in
            guard let newItem else { return }
            Task {
                if let data = try? await newItem.loadTransferable(type: Data.self),
                   let uiImage = UIImage(data: data) {
                    await store.updateAssistantAvatar(uiImage)
                }
                selectedAvatarPhoto = nil
            }
        }
        .alert("修改昵称", isPresented: $showRenameAlert) {
            TextField("输入助手名字", text: $nicknameDraft)
            Button("取消", role: .cancel) {}
            Button("保存") {
                let clean = nicknameDraft
                Task { _ = await store.updateAssistantName(clean) }
            }
        }
        .sheet(isPresented: $showPairQRSheet) {
            GeneratePairQRSheet(store: store)
        }
        .sheet(item: $selectedActivity) { entry in
            ActivityRunDetailBottomSheet(
                entry: entry,
                store: store,
                onOpenConversation: { sessionId in
                    selectedActivity = nil
                    store.selectSession(sessionId)
                    store.selectedTab = .chat
                    dismiss()
                }
            )
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .sheet(item: $selectedSchedule) { schedule in
            ScheduleDetailBottomSheet(
                schedule: schedule,
                store: store,
                onEditInChat: { item in
                    selectedSchedule = nil
                    dismiss()
                    store.draftInjectionText = "请帮我调整定时任务「\(item.name)」（当前周期：\(Self.humanReadableCron(item.cron))）："
                    store.selectedTab = .chat
                }
            )
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showFullBrowserSheet) {
            LiveBrowserSheet(store: store)
        }
        .sheet(item: $editingDoc) { doc in
            PersonaEditorModalSheet(doc: doc, store: store)
        }
    }

    // MARK: - Top Hero Header (Close X | Large Avatar + Pencil Menu [修改昵称 / 修改形象] | Share QR)

    private var heroHeaderSection: some View {
        VStack(spacing: 12) {
            TelosGlassCluster(spacing: 12) {
                HStack {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 40, height: 40)
                            .telosGlassCapsule(interactive: true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭")

                    Spacer()

                    Button {
                        showPairQRSheet = true
                    } label: {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 40, height: 40)
                            .telosGlassCapsule(interactive: true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("分享与配对二维码")
                }
                .padding(.horizontal, 18)
                .padding(.top, 8)
            }

            // Large Circular Avatar + Overlapping Pencil Menu Badge
            ZStack(alignment: .bottomTrailing) {
                CompanionAvatarView(
                    mood: store.companionMood,
                    customImage: store.customAvatarImage,
                    size: 106
                )
                .overlay(
                    Circle()
                        .strokeBorder(Color.primary.opacity(0.12), lineWidth: 1.5)
                )
                .shadow(color: .black.opacity(0.24), radius: 14, y: 6)

                Menu {
                    Button {
                        nicknameDraft = store.assistantName
                        showRenameAlert = true
                    } label: {
                        Label("修改昵称", systemImage: "pencil")
                    }

                    Button {
                        showAvatarPhotoPicker = true
                    } label: {
                        Label("修改形象", systemImage: "photo")
                    }
                } label: {
                    Image(systemName: "pencil")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.primary)
                        .frame(width: 34, height: 34)
                        .telosGlassCapsule(interactive: true)
                        .shadow(color: .black.opacity(0.22), radius: 6, y: 2)
                }
                .accessibilityLabel("编辑昵称或形象")
                .offset(x: 2, y: 2)
            }
            .padding(.top, -16)

            VStack(spacing: 6) {
                Text(store.assistantName)
                    .font(.title2.weight(.bold))
                    .foregroundStyle(.primary)

                HStack(spacing: 6) {
                    Image(systemName: "bolt.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(store.wsConnected ? Color.green : Color.orange)
                    Text(store.wsConnected ? "已连接" : "重连中…")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.primary.opacity(0.88))
                }
            }
        }
    }

    // MARK: - 5-Icon Liquid Glass Capsule Tab Bar

    private var capsuleTabBar: some View {
        HStack(spacing: 4) {
            ForEach(HubTab.allCases) { tab in
                let isSelected = selectedTab == tab
                Button {
                    UISelectionFeedbackGenerator().selectionChanged()
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.82)) {
                        selectedTab = tab
                    }
                } label: {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: tab.iconName)
                            .font(.system(size: 17, weight: isSelected ? .semibold : .regular))
                            .foregroundStyle(isSelected ? .primary : .secondary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 38)
                            .background {
                                if isSelected {
                                    Capsule()
                                        .fill(Color.primary.opacity(0.14))
                                        .matchedGeometryEffect(id: "assistant-hub-pill", in: tabNamespace)
                                }
                            }

                        if hasBadgeDot(for: tab) {
                            Circle()
                                .fill(tab == .approvals ? Color.orange : Color.green)
                                .frame(width: 6.5, height: 6.5)
                                .offset(x: -14, y: 7)
                        }
                    }
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab.title)
            }
        }
        .padding(4)
        .telosGlassCapsule()
    }

    private func hasBadgeDot(for tab: HubTab) -> Bool {
        switch tab {
        case .activities:
            return store.runsById.values.contains { $0.status == "running" }
        case .approvals:
            return !store.pendingApprovals.isEmpty
        case .browser:
            return store.liveBrowser?.active == true
        case .schedules, .memory:
            return false
        }
    }

    // MARK: - Tab 1: 处理的事情 (IMG_9318.png & IMG_9332-2.png)

    fileprivate struct ActivityEntry: Identifiable {
        let id: String
        let sessionId: String
        let title: String
        let requestText: String
        let summary: String
        let fullOutput: String
        let status: String
        let modelName: String?
        let stepCount: Int
        let errorText: String?
        let timestampMs: Double
        let isRunning: Bool
        let isScheduled: Bool
    }

    private var activityGroups: [(header: String, items: [ActivityEntry])] {
        let allMessages = store.messagesById.values.sorted { $0.seq < $1.seq }
        let dispatcherRuns = store.runsById.values
            .filter { $0.agent == "dispatcher" || $0.scheduleId != nil }
            .sorted { $0.startedAt > $1.startedAt }

        var entries: [ActivityEntry] = []
        for run in dispatcherRuns {
            let sessionMsgs = allMessages.filter { $0.sessionId == run.sessionId }
            let assistantMsgs = sessionMsgs.filter { $0.runId == run.id && $0.role == "assistant" }
            let assistantMsg = assistantMsgs.last { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? assistantMsgs.last
            let userMsg = sessionMsgs.last {
                $0.role == "user" && $0.createdAt <= run.startedAt + 2_000
            }

            let promptLine: String = {
                if let schedId = run.scheduleId, let sc = store.schedulesById[schedId] {
                    return sc.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
                }
                return userMsg?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            }()

            let rawTitle: String = {
                let t = run.title.trimmingCharacters(in: .whitespacesAndNewlines)
                let genericTitles: Set<String> = ["主对话", "新会话", "新对话", "主助手执行", "对话处理"]
                if !t.isEmpty && !genericTitles.contains(t) {
                    return t
                }
                if !promptLine.isEmpty {
                    return String(promptLine.components(separatedBy: "\n").first?.prefix(28) ?? "")
                }
                return t.isEmpty ? "对话处理" : t
            }()

            let fullOutput = assistantMsg?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

            let summary: String = {
                if run.status == "running" {
                    return "正在处理中（第 \(max(1, run.stepCount)) 步）…"
                }
                if let err = run.error, !err.isEmpty {
                    return err
                }
                if !promptLine.isEmpty && promptLine != rawTitle {
                    return promptLine.replacingOccurrences(of: "\n", with: " ")
                }
                if !fullOutput.isEmpty {
                    let clean = Self.stripMarkdownPreview(fullOutput)
                    if !clean.isEmpty { return clean }
                }
                let runTools = store.tools(forRunId: run.id)
                if let firstTool = runTools.first {
                    return "已执行 \(firstTool.name)" + (runTools.count > 1 ? " 等 \(runTools.count) 步操作" : "")
                }
                return "已完成处理"
            }()

            entries.append(
                ActivityEntry(
                    id: run.id,
                    sessionId: run.sessionId,
                    title: rawTitle,
                    requestText: promptLine,
                    summary: summary,
                    fullOutput: fullOutput,
                    status: run.status,
                    modelName: run.model,
                    stepCount: run.stepCount,
                    errorText: run.error,
                    timestampMs: run.startedAt,
                    isRunning: run.status == "running",
                    isScheduled: run.scheduleId != nil
                )
            )
        }

        let cal = Calendar.current
        var buckets: [(String, [ActivityEntry])] = []
        var indexByHeader: [String: Int] = [:]

        for item in entries {
            let date = Date(timeIntervalSince1970: item.timestampMs / 1000)
            let header: String
            if cal.isDateInToday(date) {
                header = "今天"
            } else if cal.isDateInYesterday(date) {
                header = "昨天"
            } else {
                header = date.formatted(.dateTime.month().day())
            }
            if let idx = indexByHeader[header] {
                buckets[idx].1.append(item)
            } else {
                indexByHeader[header] = buckets.count
                buckets.append((header, [item]))
            }
        }
        return buckets
    }

    @ViewBuilder
    private var activitiesContent: some View {
        let groups = activityGroups
        if groups.isEmpty {
            emptyPlaceholder(
                icon: "list.bullet.rectangle",
                title: "暂无处理记录",
                subtitle: "你在对话中交办的事项与助手的处理摘要都会按时间记录在这里"
            )
        } else {
            ForEach(groups, id: \.header) { group in
                VStack(alignment: .leading, spacing: 16) {
                    Text(group.header)
                        .font(.headline.weight(.bold))
                        .foregroundStyle(.primary)
                        .padding(.top, 4)

                    ForEach(group.items) { item in
                        Button {
                            selectedActivity = item
                        } label: {
                            HStack(alignment: .top, spacing: 14) {
                                ZStack {
                                    Circle()
                                        .fill(Color.indigo.opacity(0.22))
                                        .frame(width: 44, height: 44)
                                    if item.isRunning {
                                        ProgressView()
                                            .controlSize(.small)
                                    } else {
                                        Image(systemName: item.isScheduled ? "clock.badge.checkmark" : "circle.grid.2x2")
                                            .font(.system(size: 18, weight: .medium))
                                            .foregroundStyle(item.isScheduled ? Color.accentColor : .primary.opacity(0.85))
                                    }
                                }

                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.title)
                                        .font(.body.weight(.semibold))
                                        .foregroundStyle(.primary)
                                        .multilineTextAlignment(.leading)
                                        .lineLimit(1)

                                    Text(item.summary)
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                        .multilineTextAlignment(.leading)
                                        .lineLimit(2)

                                    Text(Self.shortClockString(ms: item.timestampMs))
                                        .font(.caption)
                                        .foregroundStyle(.tertiary)
                                }
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    // MARK: - Tab 2: 审批的记录 (IMG_9322.png)

    private struct AuditRecordItem: Identifiable {
        let id: String
        let toolName: String
        let title: String
        let detail: String
        let statusLabel: String
        let timestampMs: Double
    }

    private var auditHistoryItems: [AuditRecordItem] {
        var out: [AuditRecordItem] = []
        var coveredCallIds = Set<String>()

        let resolvedApprovals = store.approvalsById.values
            .filter { $0.status != "pending" }
            .sorted { $0.createdAt > $1.createdAt }

        for app in resolvedApprovals {
            coveredCallIds.insert(app.callId)
            out.append(
                AuditRecordItem(
                    id: "app-\(app.id)",
                    toolName: app.tool,
                    title: app.title,
                    detail: app.detail,
                    statusLabel: app.status == "approved" ? "已允许" : "已拒绝",
                    timestampMs: app.createdAt
                )
            )
        }

        // Also surface audited sensitive/external tool executions when running under auto-allow
        let auditedTools = store.toolsById.values
            .filter { !coveredCallIds.contains($0.callId) }
            .sorted { $0.startedAt > $1.startedAt }

        for tool in auditedTools.prefix(40) {
            let statusLabel: String
            switch tool.status {
            case "denied": statusLabel = "已拦截"
            case "error": statusLabel = "执行异常"
            case "running": statusLabel = "执行中"
            default: statusLabel = "已放行"
            }
            let detail = tool.args?.compactSummary ?? ""
            out.append(
                AuditRecordItem(
                    id: "tool-\(tool.callId)",
                    toolName: tool.name,
                    title: Self.friendlyToolAuditTitle(tool),
                    detail: detail.isEmpty ? tool.name : detail,
                    statusLabel: statusLabel,
                    timestampMs: tool.startedAt
                )
            )
        }

        return out.sorted { $0.timestampMs > $1.timestampMs }
    }

    @ViewBuilder
    private var approvalsContent: some View {
        if !store.pendingApprovals.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("待确认审批 (\(store.pendingApprovals.count))")
                    .font(.headline.weight(.bold))
                    .foregroundStyle(.orange)

                ForEach(store.pendingApprovals) { approval in
                    InlineApprovalCard(approval: approval, store: store)
                }
            }
        }

        VStack(alignment: .leading, spacing: 16) {
            Text("批准记录")
                .font(.headline.weight(.bold))
                .foregroundStyle(.primary)

            let records = auditHistoryItems
            if records.isEmpty {
                emptyPlaceholder(
                    icon: "checkmark.shield",
                    title: "暂无审批与审计记录",
                    subtitle: "涉及终端命令、文件改写或外部连接的放行与拦截记录会全部留档于此"
                )
            } else {
                ForEach(records) { rec in
                    let iconMeta = Self.auditIconStyle(for: rec.toolName)
                    HStack(alignment: .top, spacing: 14) {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(iconMeta.tint)
                            .frame(width: 42, height: 42)
                            .overlay {
                                Image(systemName: iconMeta.symbol)
                                    .font(.system(size: 18, weight: .semibold))
                                    .foregroundStyle(.white)
                            }

                        VStack(alignment: .leading, spacing: 4) {
                            Text(rec.title)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(.primary)
                                .lineLimit(1)

                            Text(rec.detail)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)

                            Text("\(rec.statusLabel) · \(Self.relativeTimeText(ms: rec.timestampMs))")
                                .font(.caption)
                                .foregroundStyle(.tertiary)
                        }
                        Spacer(minLength: 0)
                    }
                }
            }
        }
    }

    // MARK: - Tab 3: 浏览器界面

    @ViewBuilder
    private var browserContent: some View {
        let isActive = store.liveBrowser?.active == true
        let isUserMode = store.liveBrowser?.controlMode == "user"

        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("实时浏览器")
                    .font(.headline.weight(.bold))
                Spacer()
                HStack(spacing: 6) {
                    Circle()
                        .fill(isActive ? (isUserMode ? Color.orange : Color.green) : Color.secondary)
                        .frame(width: 7, height: 7)
                    Text(isActive ? (isUserMode ? "你已接管画面" : "助手正在浏览") : "待命就绪")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(isActive ? (isUserMode ? Color.orange : Color.green) : .secondary)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .telosGlassCapsule()
            }

            Text("助手访问网页核对信息或执行网页操作时，你可以在这里实时查看画面并随时接管控制权。")
                .font(.footnote)
                .foregroundStyle(.secondary)

            // Browser Window Preview Card
            Button {
                showFullBrowserSheet = true
            } label: {
                VStack(spacing: 0) {
                    HStack(spacing: 7) {
                        Circle().fill(Color.red.opacity(0.85)).frame(width: 9, height: 9)
                        Circle().fill(Color.yellow.opacity(0.85)).frame(width: 9, height: 9)
                        Circle().fill(Color.green.opacity(0.85)).frame(width: 9, height: 9)
                        Text(isActive && !(store.liveBrowser?.url ?? "").isEmpty ? (store.liveBrowser?.url ?? "") : "Telos 内置无头浏览器")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .padding(.leading, 4)
                        Spacer()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(Color.primary.opacity(0.06))

                    ZStack {
                        Color.black.opacity(0.35)
                        if isActive, let img = browserPreviewImage {
                            Image(uiImage: img)
                                .resizable()
                                .scaledToFit()
                        } else {
                            VStack(spacing: 10) {
                                Image(systemName: "safari")
                                    .font(.system(size: 36, weight: .light))
                                    .foregroundStyle(.secondary)
                                Text(isActive ? "正在同步实时网页画面…" : "实时画面流就绪 · 点击打开交互视窗")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                Text("支持远程触控点按、滚动与登录接管")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(28)
                        }
                    }
                    .frame(minHeight: 210)
                }
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .telosGlassCard(cornerRadius: 18, interactive: true)
            }
            .buttonStyle(.plain)

            HStack(spacing: 10) {
                TextField("输入网址直接打开（如 https://github.com）", text: $quickBrowserURL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .font(.footnote.monospaced())
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .telosGlassCard(cornerRadius: 14, interactive: true)

                Button {
                    var target = quickBrowserURL.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !target.isEmpty else {
                        showFullBrowserSheet = true
                        return
                    }
                    if !target.contains("://") { target = "https://" + target }
                    quickBrowserURL = ""
                    Task {
                        await store.performBrowserAction(LiveBrowserActionPayload(action: "open", url: target))
                        showFullBrowserSheet = true
                    }
                } label: {
                    Text("前往")
                        .font(.subheadline.weight(.semibold))
                }
                .telosGlassButtonStyle(prominent: true)
            }

            HStack(spacing: 10) {
                Button {
                    showFullBrowserSheet = true
                } label: {
                    Label("打开全屏交互浏览器", systemImage: "arrow.up.left.and.arrow.down.right")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4)
                }
                .telosGlassButtonStyle(prominent: true)

                if isActive {
                    Button {
                        Task {
                            let returningControl = isUserMode
                            await store.performBrowserAction(
                                LiveBrowserActionPayload(action: returningControl ? "handback" : "takeover")
                            )
                            if returningControl {
                                store.showToast(level: "info", text: "已交还给助手，正在自动继续处理…")
                                dismiss()
                            }
                        }
                    } label: {
                        Text(isUserMode ? "交还给助手" : "接管操作")
                            .font(.subheadline.weight(.semibold))
                            .padding(.vertical, 4)
                    }
                    .telosGlassButtonStyle()
                }
            }
        }
    }

    // MARK: - Tab 4: 定时任务 (IMG_9320.png & IMG_9321.png)

    @ViewBuilder
    private var schedulesContent: some View {
        Text("近期")
            .font(.headline.weight(.bold))
            .foregroundStyle(.primary)

        if store.orderedSchedules.isEmpty {
            emptyPlaceholder(
                icon: "clock.badge.checkmark",
                title: "暂无定时任务",
                subtitle: "在对话里直接吩咐周期安排（如「每天早 9 点帮我巡检汇报」），助手会自动创建"
            )
        } else {
            VStack(spacing: 18) {
                ForEach(store.orderedSchedules) { item in
                    Button {
                        selectedSchedule = item
                    } label: {
                        HStack(alignment: .top, spacing: 14) {
                            ScheduleLeadingBadgeIcon(cron: item.cron, enabled: item.enabled)

                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.name)
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(item.enabled ? .primary : .secondary)
                                    .multilineTextAlignment(.leading)
                                    .lineLimit(1)

                                Text(Self.scheduleTriggerTimeLine(item))
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)

                                Text(Self.scheduleCadenceSubtitle(item))
                                    .font(.caption)
                                    .foregroundStyle(.tertiary)
                                    .lineLimit(1)
                            }

                            Spacer(minLength: 0)
                        }
                        .opacity(item.enabled ? 1.0 : 0.58)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.top, 4)
        }
    }

    // MARK: - Tab 5: 助手的记忆 (IMG_9319.png)

    private struct MemoryCardPresentation: Identifiable {
        let id: String
        let target: String
        let displayTitle: String
        let subtitle: String
        let content: String
        let updatedAt: Double
        let iconName: String
        let gradientColors: [Color]
    }

    private var memoryCards: [MemoryCardPresentation] {
        guard let persona = store.persona else { return [] }
        var cards: [MemoryCardPresentation] = []

        func metaForKey(_ key: String) -> (title: String, sub: String, icon: String, colors: [Color]) {
            switch key.uppercased() {
            case "SOUL.MD":
                return (
                    "人设",
                    "请谨慎访问",
                    "heart.fill",
                    [Color(red: 0.36, green: 0.49, blue: 0.51), Color(red: 0.22, green: 0.31, blue: 0.33)]
                )
            case "MEMORY.MD":
                return (
                    "记忆",
                    "请谨慎访问",
                    "bubble.left.fill",
                    [Color(red: 0.16, green: 0.39, blue: 0.58), Color(red: 0.08, green: 0.18, blue: 0.35)]
                )
            case "USER.MD":
                return (
                    "画像",
                    "主人习惯与偏好",
                    "person.fill",
                    [Color(red: 0.32, green: 0.28, blue: 0.55), Color(red: 0.16, green: 0.15, blue: 0.32)]
                )
            case "IDENTITY.MD":
                return (
                    "身份",
                    "名字与角色设定",
                    "sparkles",
                    [Color(red: 0.20, green: 0.45, blue: 0.48), Color(red: 0.11, green: 0.24, blue: 0.29)]
                )
            case "AGENTS.MD":
                return (
                    "公约",
                    "工作区实操备忘",
                    "terminal.fill",
                    [Color(red: 0.42, green: 0.34, blue: 0.24), Color(red: 0.22, green: 0.18, blue: 0.15)]
                )
            case "PROACTIVE_PREFERENCES.MD":
                return (
                    "提醒偏好",
                    "主动服务边界",
                    "bell.fill",
                    [Color(red: 0.22, green: 0.44, blue: 0.34), Color(red: 0.12, green: 0.23, blue: 0.19)]
                )
            default:
                return (
                    "专属指令",
                    "自定义系统提示词",
                    "slider.horizontal.3",
                    [Color(red: 0.30, green: 0.33, blue: 0.42), Color(red: 0.16, green: 0.18, blue: 0.25)]
                )
            }
        }

        let orderedKeys = ["SOUL.md", "MEMORY.md", "USER.md", "IDENTITY.md", "AGENTS.md", "PROACTIVE_PREFERENCES.md"]
        for key in orderedKeys {
            if let file = persona.files.first(where: { $0.key.caseInsensitiveCompare(key) == .orderedSame }) {
                let m = metaForKey(file.key)
                cards.append(
                    MemoryCardPresentation(
                        id: file.key,
                        target: file.key,
                        displayTitle: m.title,
                        subtitle: m.sub,
                        content: file.content,
                        updatedAt: file.updatedAt,
                        iconName: m.icon,
                        gradientColors: m.colors
                    )
                )
            }
        }

        for rel in persona.relationships {
            cards.append(
                MemoryCardPresentation(
                    id: rel.target,
                    target: rel.target,
                    displayTitle: rel.title,
                    subtitle: rel.kind == "group" ? "协作群组档案" : "联系人档案",
                    content: rel.content,
                    updatedAt: rel.updatedAt,
                    iconName: rel.kind == "group" ? "person.3.fill" : "person.crop.circle.fill",
                    gradientColors: [Color(red: 0.26, green: 0.35, blue: 0.48), Color(red: 0.14, green: 0.19, blue: 0.29)]
                )
            )
        }
        return cards
    }

    @ViewBuilder
    private var memoryContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(store.assistantName)
                .font(.title3.weight(.bold))
                .foregroundStyle(.primary)

            // Full-width "✎ 编辑" Capsule Button (matching IMG_9319.png)
            Button {
                if let customPrompt = store.persona?.files.first(where: { $0.key == "CUSTOM_PROMPT.md" }) {
                    editingDoc = EditablePersonaDoc(
                        id: customPrompt.key,
                        target: customPrompt.key,
                        title: "编辑专属助手指令",
                        initialContent: customPrompt.content
                    )
                } else if let soul = store.persona?.files.first {
                    editingDoc = EditablePersonaDoc(
                        id: soul.key,
                        target: soul.key,
                        title: soul.title,
                        initialContent: soul.content
                    )
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "pencil")
                        .font(.subheadline.weight(.semibold))
                    Text("编辑")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .telosGlassCapsule(interactive: true)
            }
            .buttonStyle(.plain)

            if store.persona == nil {
                HStack {
                    Spacer()
                    ProgressView("正在加载记忆档案…")
                    Spacer()
                }
                .padding(.vertical, 32)
            } else {
                LazyVGrid(
                    columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)],
                    spacing: 12
                ) {
                    ForEach(memoryCards) { card in
                        Button {
                            editingDoc = EditablePersonaDoc(
                                id: card.target,
                                target: card.target,
                                title: card.displayTitle,
                                initialContent: card.content
                            )
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(card.displayTitle)
                                    .font(.title3.weight(.bold))
                                    .foregroundStyle(.white)
                                    .lineLimit(1)

                                Text(card.subtitle)
                                    .font(.caption)
                                    .foregroundStyle(.white.opacity(0.72))
                                    .lineLimit(1)

                                Spacer(minLength: 36)

                                HStack(alignment: .bottom) {
                                    Text(Self.dotDateString(ms: card.updatedAt))
                                        .font(.caption.monospaced())
                                        .foregroundStyle(.white.opacity(0.72))

                                    Spacer()

                                    Image(systemName: card.iconName)
                                        .font(.system(size: 20, weight: .semibold))
                                        .foregroundStyle(.white.opacity(0.68))
                                }
                            }
                            .padding(18)
                            .frame(maxWidth: .infinity, minHeight: 168, alignment: .topLeading)
                            .background(
                                LinearGradient(
                                    colors: card.gradientColors,
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 24, style: .continuous)
                                    .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.8)
                            )
                            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                            .shadow(color: .black.opacity(0.18), radius: 8, y: 4)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.top, 2)
            }
        }
    }

    // MARK: - Formatting & Icon Helpers

    @ViewBuilder
    private func emptyPlaceholder(icon: String, title: String, subtitle: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 32, weight: .light))
                .foregroundStyle(.secondary)
            Text(title)
                .font(.subheadline.weight(.semibold))
            Text(subtitle)
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 36)
        .telosGlassCard(cornerRadius: 20)
    }

    static func stripMarkdownPreview(_ raw: String) -> String {
        let lines = raw
            .components(separatedBy: "\n")
            .map { line in
                line
                    .replacingOccurrences(of: #"^#{1,6}\s+"#, with: "", options: .regularExpression)
                    .replacingOccurrences(of: "**", with: "")
                    .replacingOccurrences(of: "`", with: "")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
            }
            .filter { !$0.isEmpty && !$0.hasPrefix("```") }
        return lines.prefix(2).joined(separator: " ")
    }

    static func shortClockString(ms: Double) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "h:mma"
        return f.string(from: d).lowercased()
    }

    private static func dotDateString(ms: Double) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "MM.dd.yy"
        return f.string(from: d)
    }

    private static func relativeTimeText(ms: Double) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000)
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.unitsStyle = .full
        return formatter.localizedString(for: date, relativeTo: Date())
    }

    private static func friendlyToolAuditTitle(_ tool: ToolCallRecord) -> String {
        switch tool.name {
        case "bash", "shell_exec": return "在本机终端执行命令"
        case "fs_write": return "写入或修改工作区文件"
        case "fs_read", "fs_list": return "读取本机工作区文件"
        case "web_fetch": return "外部网页连接抓取"
        case "browser_open", "browser_act", "browser_screenshot": return "内置浏览器网页访问"
        case "mcp_call", "mcp_list_tools": return "调用外部 MCP 设备/服务"
        case "spawn_subagents", "delegate_task": return "派发并行子代理执行"
        default: return "调用工具：\(tool.name)"
        }
    }

    private static func auditIconStyle(for toolName: String) -> (symbol: String, tint: Color) {
        switch toolName {
        case "web_fetch", "mcp_call", "mcp_list_tools":
            return ("cloud.fill", .orange)
        case "bash", "shell_exec":
            return ("terminal.fill", .indigo)
        case "browser_open", "browser_act", "browser_screenshot":
            return ("globe", .blue)
        case "fs_write":
            return ("doc.badge.gearshape.fill", .teal)
        default:
            return ("circle.grid.2x2", Color(.systemGray2))
        }
    }

    static func humanReadableCron(_ cron: String) -> String {
        let parts = cron.split(separator: " ").map(String.init)
        guard parts.count == 5 else { return cron }
        let (minPart, hourPart, dom, mon, dow) = (parts[0], parts[1], parts[2], parts[3], parts[4])

        if minPart.hasPrefix("*/"), hourPart == "*", dom == "*", mon == "*", dow == "*" {
            let n = minPart.dropFirst(2)
            return "每\(n)分钟"
        }
        if minPart == "0", hourPart.hasPrefix("*/"), dom == "*", mon == "*", dow == "*" {
            let n = hourPart.dropFirst(2)
            return "每\(n)小时"
        }
        if minPart == "0", hourPart == "*", dom == "*", mon == "*", dow == "*" {
            return "每小时整点"
        }
        if let m = Int(minPart), let h = Int(hourPart), dom == "*", mon == "*" {
            let hhmm = String(format: "%02d:%02d", h, m)
            let weekdayMap: [String: String] = [
                "0": "星期日", "7": "星期日", "1": "星期一", "2": "星期二",
                "3": "星期三", "4": "星期四", "5": "星期五", "6": "星期六"
            ]
            if dow == "*" {
                return "每天 \(hhmm)"
            }
            if dow == "1-5" {
                return "工作日 \(hhmm)"
            }
            if let wd = weekdayMap[dow] {
                return "每周\(wd) \(hhmm)"
            }
        }
        return cron
    }

    private static func scheduleTriggerTimeLine(_ item: TelosSchedule) -> String {
        let targetMs = item.nextRunAt ?? item.lastRunAt
        guard let targetMs else { return "等待首次调度" }
        let date = Date(timeIntervalSince1970: targetMs / 1000)
        if Calendar.current.isDateInToday(date) {
            return shortClockString(ms: targetMs)
        }
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M月d日 E h:mma"
        return f.string(from: date)
    }

    private static func scheduleCadenceSubtitle(_ item: TelosSchedule) -> String {
        let base = humanReadableCron(item.cron)
        if item.budgetPreset == .max {
            return "\(base) · 高词元消耗任务"
        }
        if item.budgetPreset == .saver {
            return "\(base) · 省钱档任务"
        }
        return base
    }
}

// MARK: - Schedule Leading Icon Badge (Clock vs Calendar+Clock, matching IMG_9320.png)

private struct ScheduleLeadingBadgeIcon: View {
    let cron: String
    let enabled: Bool

    private var isFrequentInterval: Bool {
        cron.hasPrefix("*/") || cron.contains(" */") || cron.hasPrefix("0 * ")
    }

    var body: some View {
        if isFrequentInterval {
            ZStack {
                Circle()
                    .fill(Color.white.opacity(0.92))
                    .frame(width: 42, height: 42)
                Image(systemName: "clock")
                    .font(.system(size: 21, weight: .medium))
                    .foregroundStyle(Color.black.opacity(0.82))
            }
        } else {
            ZStack(alignment: .bottomTrailing) {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color.white.opacity(0.92))
                    .frame(width: 40, height: 40)
                    .overlay {
                        Image(systemName: "calendar")
                            .font(.system(size: 19, weight: .medium))
                            .foregroundStyle(Color.black.opacity(0.75))
                    }

                Circle()
                    .fill(Color.orange)
                    .frame(width: 16, height: 16)
                    .overlay {
                        Image(systemName: "clock.fill")
                            .font(.system(size: 9))
                            .foregroundStyle(.white)
                    }
                    .offset(x: 3, y: 3)
            }
            .frame(width: 42, height: 42)
        }
    }
}

// MARK: - Activity Run Detail Bottom Sheet (IMG_9332-2.png)

private struct ActivityRunDetailBottomSheet: View {
    let entry: AssistantProfileSheet.ActivityEntry
    @Bindable var store: TelosStore
    let onOpenConversation: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var expandedToolIds: Set<String> = []

    private var liveRun: TelosRun? {
        store.runsById[entry.id]
    }

    private var currentStatus: String {
        liveRun?.status ?? entry.status
    }

    private var runTools: [ToolCallRecord] {
        store.tools(forRunId: entry.id)
    }

    private var currentOutput: String {
        let msgs = store.messagesById.values
            .filter { $0.runId == entry.id && $0.role == "assistant" }
            .sorted { $0.seq < $1.seq }
        if let latest = msgs.last(where: { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })?.text {
            return latest.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return entry.fullOutput
    }

    private var statusBadge: (text: String, fg: Color, bg: Color) {
        switch currentStatus {
        case "running":
            return ("进行中", .blue, Color.blue.opacity(0.18))
        case "failed":
            return ("失败", .red, Color.red.opacity(0.18))
        case "cancelled":
            return ("已取消", .secondary, Color.primary.opacity(0.10))
        default:
            return ("已完成", .green, Color.green.opacity(0.18))
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // Top Status Pill + Close Button
                HStack(alignment: .center) {
                    Text(statusBadge.text)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(statusBadge.fg)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(statusBadge.bg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                    if let model = liveRun?.model ?? entry.modelName, !model.isEmpty {
                        Text(model)
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }

                    Spacer()

                    if currentStatus == "running", let run = liveRun, run.agent == "dispatcher" {
                        Button(role: .destructive) {
                            Task {
                                await store.cancelActiveRun()
                                dismiss()
                            }
                        } label: {
                            Label("终止", systemImage: "stop.fill")
                                .font(.caption.weight(.semibold))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(Color.red.opacity(0.14), in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(.red)
                    }

                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(.primary.opacity(0.85))
                            .frame(width: 36, height: 36)
                            .background(Color.primary.opacity(0.08), in: Circle())
                            .overlay(Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.7))
                    }
                    .buttonStyle(.plain)
                }

                // Title, Request Subtitle & Timestamp
                VStack(alignment: .leading, spacing: 6) {
                    Text(entry.title)
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.primary)

                    if !entry.requestText.isEmpty && entry.requestText != entry.title {
                        Text(entry.requestText)
                            .font(.subheadline)
                            .foregroundStyle(.primary.opacity(0.88))
                            .lineLimit(3)
                    }

                    Text(AssistantProfileSheet.shortClockString(ms: entry.timestampMs))
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }

                Divider()
                    .opacity(0.45)

                // Model Output / Result Summary
                if let err = liveRun?.error ?? entry.errorText, !err.isEmpty {
                    Text(err)
                        .font(.subheadline)
                        .foregroundStyle(.red)
                        .textSelection(.enabled)
                        .lineSpacing(4)
                } else if !currentOutput.isEmpty {
                    Text(currentOutput)
                        .font(.subheadline)
                        .foregroundStyle(.primary.opacity(0.9))
                        .textSelection(.enabled)
                        .lineSpacing(4)
                } else if currentStatus == "running" {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("正在生成输出内容…")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }

                // Execution Steps Timeline (MAIN / SCHEDULE)
                if !runTools.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(entry.isScheduled ? "SCHEDULE" : "MAIN")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .tracking(0.8)
                            .padding(.top, 8)
                            .padding(.bottom, 12)

                        ForEach(Array(runTools.enumerated()), id: \.element.id) { index, tool in
                            toolTimelineRow(tool: tool, isLast: index == runTools.count - 1)
                        }
                    }
                } else if let run = liveRun {
                    HStack(spacing: 12) {
                        Label("本次为纯模型回复，未调用外部工具", systemImage: "sparkles")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Spacer()
                        if run.tokenIn + run.tokenOut > 0 {
                            Text("\(run.tokenIn + run.tokenOut) tokens")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.tertiary)
                        }
                    }
                    .padding(.top, 4)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 20)
            .padding(.bottom, 28)
        }
        .background(Color(.systemBackground))
    }

    @ViewBuilder
    private func toolTimelineRow(tool: ToolCallRecord, isLast: Bool) -> some View {
        let isExpanded = expandedToolIds.contains(tool.callId)
        let title = Self.friendlyToolTitle(tool)
        let subtitle = Self.friendlyToolSubtitle(tool)

        HStack(alignment: .top, spacing: 12) {
            // Timeline Icon + Vertical Dotted Connector
            VStack(spacing: 0) {
                Group {
                    if tool.status == "running" {
                        ProgressView()
                            .controlSize(.mini)
                    } else if tool.status == "error" || tool.status == "denied" {
                        Image(systemName: "exclamationmark.circle")
                            .font(.system(size: 18, weight: .regular))
                            .foregroundStyle(.orange)
                    } else {
                        Image(systemName: "checkmark.circle")
                            .font(.system(size: 18, weight: .regular))
                            .foregroundStyle(.green)
                    }
                }
                .frame(width: 22, height: 22)

                if !isLast {
                    DottedVerticalLine()
                        .stroke(
                            Color.secondary.opacity(0.35),
                            style: StrokeStyle(lineWidth: 1.5, dash: [2, 3])
                        )
                        .frame(width: 2)
                        .frame(minHeight: 28, maxHeight: .infinity)
                        .padding(.vertical, 3)
                }
            }
            .frame(width: 22)

            // Tool Description + Expandable Raw Details
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        if isExpanded {
                            expandedToolIds.remove(tool.callId)
                        } else {
                            expandedToolIds.insert(tool.callId)
                        }
                    }
                } label: {
                    HStack(alignment: .top, spacing: 8) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(title)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.primary)
                                .multilineTextAlignment(.leading)
                                .lineLimit(isExpanded ? nil : 2)

                            if !subtitle.isEmpty {
                                Text(subtitle)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.leading)
                                    .lineLimit(isExpanded ? nil : 2)
                            }
                        }
                        Spacer(minLength: 4)
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .padding(.top, 4)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if isExpanded {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(tool.name)
                                .font(.caption2.monospaced().weight(.semibold))
                                .foregroundStyle(.secondary)
                            if let ms = tool.durationMs {
                                Text("· \(Int(ms))ms")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.tertiary)
                            }
                            Spacer()
                            if let copyText = tool.error ?? tool.result ?? tool.args?.compactSummary, !copyText.isEmpty {
                                Button {
                                    UIPasteboard.general.string = copyText
                                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                } label: {
                                    Label("复制", systemImage: "doc.on.doc")
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }
                                .buttonStyle(.plain)
                            }
                        }

                        if let args = tool.args?.compactSummary, !args.isEmpty {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("参数")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                                Text(args)
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                            }
                        }

                        if let err = tool.error, !err.isEmpty {
                            Text(err)
                                .font(.caption2.monospaced())
                                .foregroundStyle(.red)
                                .textSelection(.enabled)
                        } else if let res = tool.result?.trimmingCharacters(in: .whitespacesAndNewlines), !res.isEmpty {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("输出")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                                Text(String(res.prefix(2000)))
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.primary.opacity(0.85))
                                    .textSelection(.enabled)
                            }
                        }
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
            .padding(.bottom, isLast ? 4 : 14)
        }
    }

    private static func argString(_ args: JSONValue?, keys: [String]) -> String? {
        guard case .object(let dict) = args else { return nil }
        for key in keys {
            if case .string(let val) = dict[key] {
                let clean = val.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty { return clean }
            }
        }
        return nil
    }

    private static func friendlyToolTitle(_ tool: ToolCallRecord) -> String {
        switch tool.name {
        case "browser_open":
            if let url = argString(tool.args, keys: ["url"]) {
                return "已打开页面：\(url)"
            }
            return "已打开网页"
        case "browser_act":
            let act = argString(tool.args, keys: ["action"]) ?? "操作"
            if let ref = argString(tool.args, keys: ["ref"]) {
                return "网页交互：\(act) (\(ref))"
            }
            return "网页交互：\(act)"
        case "browser_close":
            return "已关闭无头浏览器"
        case "browser_screenshot":
            return "已截取网页画面"
        case "web_fetch":
            if let url = argString(tool.args, keys: ["url"]) {
                return "抓取网页：\(url)"
            }
            return "抓取网页内容"
        case "fs_read":
            if let p = argString(tool.args, keys: ["path", "file"]) {
                return "读取 \(p)"
            }
            return "读取文件"
        case "fs_write":
            if let p = argString(tool.args, keys: ["path", "file"]) {
                return "已编辑 \(p)"
            }
            return "写入文件"
        case "fs_list":
            if let p = argString(tool.args, keys: ["path", "dir"]) {
                return "查看目录 \(p)"
            }
            return "查看工作区目录"
        case "bash":
            if let cmd = argString(tool.args, keys: ["command", "cmd"]) {
                return "执行终端命令：\(String(cmd.prefix(48)))"
            }
            return "执行终端命令"
        case "persona_read", "memory_read":
            if let t = argString(tool.args, keys: ["target", "file"]) {
                return "读取 ~/\(t)"
            }
            return "读取记忆档案"
        case "persona_write", "memory_write":
            if let t = argString(tool.args, keys: ["target", "file"]) {
                return "已编辑 ~/\(t)"
            }
            return "更新记忆档案"
        case "mcp_call":
            let toolName = argString(tool.args, keys: ["tool", "name"]) ?? ""
            return toolName.isEmpty ? "调用外部连接器" : "调用连接器：\(toolName)"
        case "schedule_create":
            if let n = argString(tool.args, keys: ["name"]) {
                return "创建定时任务：\(n)"
            }
            return "创建定时任务"
        case "task_create", "task_update":
            if let t = argString(tool.args, keys: ["title"]) {
                return "更新事务：\(t)"
            }
            return "更新事务记录"
        case "resource_create", "resource_update":
            if let n = argString(tool.args, keys: ["name"]) {
                return "更新资源：\(n)"
            }
            return "更新资源池"
        case "side_chat_create":
            if let t = argString(tool.args, keys: ["title"]) {
                return "创建旁聊：\(t)"
            }
            return "创建旁聊"
        case "side_chat_list":
            return "查看旁聊列表"
        default:
            return "调用 \(tool.name)"
        }
    }

    private static func friendlyToolSubtitle(_ tool: ToolCallRecord) -> String {
        if let err = tool.error?.trimmingCharacters(in: .whitespacesAndNewlines), !err.isEmpty {
            return err.replacingOccurrences(of: "\n", with: " ")
        }
        if let res = tool.result?.trimmingCharacters(in: .whitespacesAndNewlines), !res.isEmpty {
            let singleLine = res.replacingOccurrences(of: "\n", with: " ")
            return String(singleLine.prefix(120))
        }
        if let args = tool.args?.compactSummary, !args.isEmpty {
            return String(args.prefix(100))
        }
        return ""
    }
}

private struct DottedVerticalLine: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.midX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
        return path
    }
}

// MARK: - Schedule Detail Bottom Sheet (matching IMG_9321.png 1:1)

private struct ScheduleDetailBottomSheet: View {
    let schedule: TelosSchedule
    @Bindable var store: TelosStore
    let onEditInChat: (TelosSchedule) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var showRunDetail: Bool = false

    private var current: TelosSchedule {
        store.schedulesById[schedule.id] ?? schedule
    }

    @ViewBuilder
    private func scheduleRunRow(_ run: TelosRun) -> some View {
        let timeLabel = "\(Self.dayAndWeekday(ms: run.startedAt)) \(Self.time24h(ms: run.startedAt))"
        let statusLabel: String = {
            switch run.status {
            case "running": return "后台运行中"
            case "failed": return "失败"
            case "cancelled": return "已取消"
            default: return "已完成"
            }
        }()
        let statusColor: Color = run.status == "running" ? .accentColor : (run.status == "failed" ? .red : .secondary)
        let reportText = store.messagesById.values.first(where: { $0.runId == run.id && $0.role == "assistant" })?.text

        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(timeLabel)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.secondary)
                Spacer()
                Text(statusLabel)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(statusColor)
            }
            if let err = run.error, !err.isEmpty {
                Text(err)
                    .font(.caption)
                    .foregroundStyle(.red)
                    .lineLimit(2)
            } else if let reportText, !reportText.isEmpty {
                Text(AssistantProfileSheet.stripMarkdownPreview(reportText))
                    .font(.caption)
                    .foregroundStyle(.primary.opacity(0.85))
                    .lineLimit(3)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // Top Pills + Close Button
                HStack(spacing: 8) {
                    Text(current.enabled ? "已预定" : "已暂停")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color.primary.opacity(0.08), in: Capsule())

                    if current.budgetPreset == .max {
                        Text("高词元消耗任务")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.orange)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(Color.orange.opacity(0.16), in: Capsule())
                    } else if let preset = current.budgetPreset {
                        Text("\(preset.label)档")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(Color.primary.opacity(0.08), in: Capsule())
                    }

                    Spacer()

                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(.secondary)
                            .frame(width: 34, height: 34)
                            .background(Color.primary.opacity(0.08), in: Circle())
                    }
                    .buttonStyle(.plain)
                }

                VStack(alignment: .leading, spacing: 4) {
                    Text(current.name)
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.primary)
                    Text(AssistantProfileSheet.humanReadableCron(current.cron))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }

                // Enable Switch Card
                HStack {
                    Text("已启用")
                        .font(.body.weight(.medium))
                    Spacer()
                    Toggle(
                        "",
                        isOn: Binding(
                            get: { current.enabled },
                            set: { next in
                                Task { await store.toggleSchedule(current, enabled: next) }
                            }
                        )
                    )
                    .labelsHidden()
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .telosGlassCard(cornerRadius: 18)

                // Next & Last Run Card
                VStack(spacing: 0) {
                    if let nextMs = current.nextRunAt {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(Self.dayAndWeekday(ms: nextMs))
                                    .font(.body)
                                Text(Self.time24h(ms: nextMs))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text(current.enabled ? "已预定" : "已暂停")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 13)

                        Divider().padding(.leading, 16)
                    }

                    if let lastMs = current.lastRunAt {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(Self.dayAndWeekday(ms: lastMs))
                                    .font(.body)
                                Text(Self.time24h(ms: lastMs))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text(current.lastStatus == "error" ? "失败" : (current.lastStatus == "running" ? "运行中" : "成功"))
                                .font(.subheadline)
                                .foregroundStyle(current.lastStatus == "error" ? .red : .secondary)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 13)

                        Divider().padding(.leading, 16)
                    }

                    Button {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            showRunDetail.toggle()
                        }
                    } label: {
                        HStack {
                            Text("查看运行记录")
                                .font(.body)
                                .foregroundStyle(.primary)
                            Spacer()
                            Image(systemName: showRunDetail ? "chevron.down" : "chevron.right")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                    }
                    .buttonStyle(.plain)

                    if showRunDetail {
                        let historyRuns = store.runsById.values
                            .filter { $0.scheduleId == current.id }
                            .sorted { $0.startedAt > $1.startedAt }
                        VStack(alignment: .leading, spacing: 10) {
                            Text("累计执行 \(current.runCount) 次 · 后台静默运行并汇报至主聊 · Cron: \(current.cron)")
                                .font(.caption.monospaced())
                                .foregroundStyle(.secondary)
                            Text(current.prompt)
                                .font(.footnote)
                                .foregroundStyle(.primary.opacity(0.9))
                            if let err = current.lastError, !err.isEmpty {
                                Text("最近报错：\(err)")
                                    .font(.caption)
                                    .foregroundStyle(.red)
                            }
                            if !historyRuns.isEmpty {
                                Divider().padding(.vertical, 2)
                                ForEach(Array(historyRuns.prefix(8))) { run in
                                    scheduleRunRow(run)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16)
                        .padding(.bottom, 14)
                    }
                }
                .telosGlassCard(cornerRadius: 18)

                // Action Buttons (在聊天中编辑 / 立即运行 / 删除)
                VStack(spacing: 10) {
                    Button {
                        onEditInChat(current)
                    } label: {
                        Text("在聊天中编辑")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                            .background(Color.blue, in: Capsule())
                    }
                    .buttonStyle(.plain)

                    Button {
                        Task {
                            await store.runScheduleNow(current)
                            dismiss()
                        }
                    } label: {
                        Text("立即运行")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.primary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                            .telosGlassCapsule(interactive: true)
                    }
                    .buttonStyle(.plain)

                    Button(role: .destructive) {
                        Task {
                            await store.deleteSchedule(current)
                            dismiss()
                        }
                    } label: {
                        Text("删除")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.red)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.top, 4)
            }
            .padding(20)
        }
        .background { LiquidAmbientBackdrop() }
    }

    private static func dayAndWeekday(ms: Double) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M月d日 E"
        return f.string(from: d)
    }

    private static func time24h(ms: Double) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm"
        return f.string(from: d)
    }
}

// MARK: - Persona Markdown Editor Modal

private struct PersonaEditorModalSheet: View {
    let doc: AssistantProfileSheet.EditablePersonaDoc
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var text: String = ""
    @State private var saving: Bool = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                TextEditor(text: $text)
                    .font(.footnote.monospaced())
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
            }
            .navigationTitle(doc.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") {
                        Task {
                            saving = true
                            let ok = await store.savePersonaTarget(target: doc.target, content: text)
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving)
                }
            }
            .onAppear {
                text = doc.initialContent
            }
        }
    }
}


