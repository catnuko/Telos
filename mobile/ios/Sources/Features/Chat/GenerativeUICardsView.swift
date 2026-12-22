import SwiftUI

// MARK: - Generative UI Stack Attached to Chat Messages

struct GenerativeUICardsStackView: View {
    let tools: [ToolCallRecord]
    @Bindable var store: TelosStore

    private var renderableTools: [ToolCallRecord] {
        let candidates = tools.filter { tool in
            if tool.name == "space_update_data" { return false }
            if tool.ui != nil { return true }
            if tool.name == "resource_create" && tool.status == "denied" { return true }
            return false
        }
        // 同一气泡或挂起栈内若针对同一个空间存在多次 space_card，仅保留最新一张，杜绝重复刷屏
        var latestSpaceCallIdBySpaceId: [String: String] = [:]
        for tool in candidates {
            if tool.ui?.kind == "space_card", let spId = tool.ui?.space?.id, !spId.isEmpty {
                latestSpaceCallIdBySpaceId[spId] = tool.callId
            }
        }
        return candidates.filter { tool in
            if tool.ui?.kind == "space_card", let spId = tool.ui?.space?.id, !spId.isEmpty {
                return latestSpaceCallIdBySpaceId[spId] == tool.callId
            }
            return true
        }
    }

    var body: some View {
        if !renderableTools.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(renderableTools) { tool in
                    if let ui = tool.ui {
                        switch ui.kind {
                        case "resource_card":
                            if let snap = ui.resource {
                                InlineResourceGenUICard(snapshot: snap, action: ui.action, store: store)
                            }
                        case "task_card":
                            if let tasks = ui.tasks, !tasks.isEmpty {
                                ForEach(tasks, id: \.id) { snap in
                                    InlineTaskGenUICard(snapshot: snap, action: ui.action, store: store)
                                }
                            }
                        case "schedule_card":
                            if let sc = ui.schedule {
                                InlineScheduleGenUICard(snapshot: sc, action: ui.action, store: store)
                            }
                        case "space_card":
                            if let sp = ui.space {
                                InlineSpaceGenUICard(snapshot: sp, action: ui.action, store: store)
                            }
                        case "side_chat_card":
                            if let side = ui.sideChat {
                                InlineSideChatGenUICard(snapshot: side, badge: ui.badge, store: store)
                            }
                        case "custom_card":
                            InlineCustomGenUICard(payload: ui, store: store)
                        default:
                            EmptyView()
                        }
                    } else if tool.name == "resource_create" && tool.status == "denied" {
                        HStack(spacing: 8) {
                            Image(systemName: "cube.transparent")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text("已跳过创建该资源")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .telosGlassCapsule()
                    }
                }
            }
            .frame(maxWidth: 344, alignment: .leading)
        }
    }
}

// MARK: - 1. Resource Proposal Approval Card (Pending Confirmation in Chat)

struct ResourceProposalApprovalCard: View {
    let approval: TelosApproval
    let snapshot: GenerativeUIResourceSnapshot?
    @Bindable var store: TelosStore
    @State private var busy = false

    private var iconName: String {
        if let snap = snapshot {
            return TelosIconResolver.symbol(iconHint: snap.icon, kind: snap.kind)
        }
        return "cube.box.fill"
    }

    private var categoryTitle: String {
        snapshot?.categoryLabel ?? "动态资源"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 9) {
                Image(systemName: iconName)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.cyan)
                    .frame(width: 32, height: 32)
                    .background(Color.cyan.opacity(0.15), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(categoryTitle)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.cyan)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Color.cyan.opacity(0.14), in: Capsule())

                        Text("询问是否沉淀为资源")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Text(snapshot?.name ?? approval.title)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.primary)
                }
                Spacer()
            }

            if let desc = snapshot?.description, !desc.isEmpty {
                Text(desc)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else if !approval.detail.isEmpty {
                Text(approval.detail)
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(6)
            }

            if let fields = snapshot?.fields, !fields.isEmpty {
                VStack(spacing: 5) {
                    ForEach(fields.sorted(by: { $0.key < $1.key }), id: \.key) { pair in
                        HStack {
                            Text(pair.key)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(.secondary)
                            Spacer()
                            Text(pair.value)
                                .font(.caption2.monospaced())
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                        }
                    }
                }
                .padding(9)
                .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            if (snapshot?.envName != nil) || (snapshot?.hasSecret == true) {
                HStack(spacing: 6) {
                    if let env = snapshot?.envName, !env.isEmpty {
                        Text("$\(env)")
                            .font(.caption2.monospaced().weight(.medium))
                            .foregroundStyle(.cyan)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Color.cyan.opacity(0.12), in: Capsule())
                    }
                    if snapshot?.hasSecret == true {
                        Label("\(snapshot?.secretMask ?? "密钥") · 保险箱加密", systemImage: "lock.shield.fill")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Color.secondary.opacity(0.12), in: Capsule())
                    }
                }
            }

            if let preview = snapshot?.contentPreview, !preview.isEmpty {
                Text(preview)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(4)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            }

            TelosGlassCluster(spacing: 10) {
                HStack(spacing: 10) {
                    Button {
                        Task {
                            busy = true
                            await store.resolveApproval(approval, approved: false)
                            busy = false
                        }
                    } label: {
                        Text("暂不创建")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .telosGlassButtonStyle()
                    .disabled(busy)

                    Button {
                        Task {
                            busy = true
                            await store.resolveApproval(approval, approved: true)
                            busy = false
                        }
                    } label: {
                        Text("确认创建")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .telosGlassButtonStyle(prominent: true)
                    .disabled(busy)
                }
            }
        }
        .padding(14)
        .telosGlassCard(cornerRadius: 20, tint: .cyan.opacity(0.14))
    }
}

// MARK: - 2. Persistent Live Resource Card in Chat

struct InlineResourceGenUICard: View {
    let snapshot: GenerativeUIResourceSnapshot
    let action: String?
    @Bindable var store: TelosStore

    private var liveResource: TelosResource? {
        guard let id = snapshot.id else { return nil }
        return store.resourcesById[id]
    }

    private var isRemoved: Bool {
        snapshot.id != nil && liveResource == nil
    }

    private var displayTitle: String {
        liveResource?.name ?? snapshot.name
    }

    private var displayCategory: String {
        liveResource?.kindLabel ?? snapshot.categoryLabel
    }

    private var displayDescription: String {
        liveResource?.description ?? snapshot.description
    }

    private var displaySymbol: String {
        if let live = liveResource { return live.symbolName }
        return TelosIconResolver.symbol(iconHint: snapshot.icon, kind: snapshot.kind)
    }

    private var displayFields: [(key: String, value: String)] {
        let dict = liveResource?.fields ?? snapshot.fields ?? [:]
        return dict.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
    }

    private var displayEnvName: String? {
        liveResource?.envName ?? snapshot.envName
    }

    private var displaySecretMask: String? {
        if (liveResource?.hasSecret ?? snapshot.hasSecret) == true {
            return liveResource?.secretMask ?? snapshot.secretMask ?? "已加密"
        }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: displaySymbol)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(isRemoved ? Color.secondary : Color.cyan)
                    .frame(width: 32, height: 32)
                    .background((isRemoved ? Color.secondary : Color.cyan).opacity(0.14), in: RoundedRectangle(cornerRadius: 9, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(displayCategory)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.cyan)
                        Text("·")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                        Text(isRemoved ? "已移除" : (action == "updated" ? "已更新资源" : "已沉淀资源"))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Text(displayTitle)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(isRemoved ? Color.secondary : Color.primary)
                        .lineLimit(1)
                }

                Spacer()

                if let live = liveResource {
                    Toggle(
                        "",
                        isOn: Binding(
                            get: { live.online },
                            set: { next in
                                Task { await store.patchResource(live, online: next) }
                            }
                        )
                    )
                    .labelsHidden()
                    .scaleEffect(0.82)
                }
            }

            if !displayDescription.isEmpty {
                Text(displayDescription)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }

            if !displayFields.isEmpty {
                VStack(spacing: 4) {
                    ForEach(displayFields.prefix(4), id: \.key) { item in
                        HStack {
                            Text(item.key)
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                            Spacer()
                            Text(item.value)
                                .font(.caption2.monospaced())
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                        }
                    }
                }
                .padding(8)
                .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            }

            HStack(spacing: 6) {
                if let env = displayEnvName, !env.isEmpty {
                    Text("$\(env)")
                        .font(.caption2.monospaced())
                        .foregroundStyle(.cyan)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(Color.cyan.opacity(0.12), in: Capsule())
                }
                if let mask = displaySecretMask {
                    Label(mask, systemImage: "lock.fill")
                        .font(.caption2.monospaced())
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(Color.secondary.opacity(0.12), in: Capsule())
                }
                Spacer()
                if let live = liveResource {
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        store.inspectingResourceFromChat = live
                    } label: {
                        HStack(spacing: 3) {
                            Text("详情与修改")
                            Image(systemName: "chevron.right")
                        }
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(13)
        .telosGlassCard(cornerRadius: 18, tint: .cyan.opacity(0.10), interactive: liveResource != nil)
    }
}

// MARK: - 3. Persistent Live Task / Affair Card in Chat

struct InlineTaskGenUICard: View {
    let snapshot: GenerativeUITaskSnapshot
    let action: String?
    @Bindable var store: TelosStore

    private var liveTask: TelosTask? {
        store.tasksById[snapshot.id]
    }

    private var phase: String {
        liveTask?.phase ?? snapshot.phase
    }

    private var phaseLabel: String {
        switch phase {
        case "running": return "执行中"
        case "blocked": return "待介入"
        case "pending": return "排队中"
        case "completed": return "已完成"
        case "cancelled": return "已取消"
        default: return phase
        }
    }

    private var phaseColor: Color {
        switch phase {
        case "running": return .cyan
        case "blocked": return .orange
        case "completed": return .green
        case "cancelled": return .secondary
        default: return .indigo
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 9) {
                Button {
                    guard let live = liveTask else { return }
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    let next = live.phase == "completed" ? "pending" : "completed"
                    Task { await store.updateTaskPhase(live, phase: next) }
                } label: {
                    if phase == "running" {
                        ProgressView()
                            .controlSize(.small)
                            .frame(width: 24, height: 24)
                    } else {
                        Image(systemName: phase == "completed" ? "checkmark.circle.fill" : (phase == "blocked" ? "exclamationmark.circle.fill" : "circle.dashed"))
                            .font(.title3)
                            .foregroundStyle(phaseColor)
                    }
                }
                .buttonStyle(.plain)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("事务")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(phaseColor)
                        Text("·")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                        Text(phaseLabel)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(phaseColor)
                    }
                    Text(liveTask?.title ?? snapshot.title)
                        .font(.subheadline.weight(.bold))
                        .strikethrough(phase == "completed")
                        .foregroundStyle(phase == "completed" ? Color.secondary : Color.primary)
                        .lineLimit(1)
                }

                Spacer()

                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    store.selectedTab = .goals
                } label: {
                    Image(systemName: "arrow.up.right.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
            }

            let obj = liveTask?.objective ?? snapshot.objective
            if !obj.isEmpty {
                Text(obj)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .padding(13)
        .telosGlassCard(cornerRadius: 18, tint: phaseColor.opacity(0.10), interactive: true)
    }
}

// MARK: - 4. Persistent Live Schedule Card in Chat

struct InlineScheduleGenUICard: View {
    let snapshot: GenerativeUIScheduleSnapshot
    let action: String?
    @Bindable var store: TelosStore

    private var liveSchedule: TelosSchedule? {
        store.schedulesById[snapshot.id]
    }

    private var isEnabled: Bool {
        liveSchedule?.enabled ?? snapshot.enabled
    }

    private var nextRunText: String? {
        guard let ts = liveSchedule?.nextRunAt ?? snapshot.nextRunAt else { return nil }
        let date = Date(timeIntervalSince1970: ts / 1000)
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 9) {
                Image(systemName: "clock.badge.checkmark.fill")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(isEnabled ? Color.purple : Color.secondary)
                    .frame(width: 30, height: 30)
                    .background((isEnabled ? Color.purple : Color.secondary).opacity(0.14), in: RoundedRectangle(cornerRadius: 9, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    Text("定时任务")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.purple)
                    Text(liveSchedule?.name ?? snapshot.name)
                        .font(.subheadline.weight(.bold))
                        .lineLimit(1)
                }

                Spacer()

                if let live = liveSchedule {
                    Toggle(
                        "",
                        isOn: Binding(
                            get: { live.enabled },
                            set: { next in
                                Task { await store.toggleSchedule(live, enabled: next) }
                            }
                        )
                    )
                    .labelsHidden()
                    .scaleEffect(0.82)
                }
            }

            HStack(spacing: 8) {
                Text(liveSchedule?.cron ?? snapshot.cron)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.purple)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(Color.purple.opacity(0.12), in: Capsule())

                if let nextRunText, isEnabled {
                    Text("下次：\(nextRunText)")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Spacer()

                if let live = liveSchedule {
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        Task { await store.runScheduleNow(live) }
                    } label: {
                        Label("跑一次", systemImage: "play.fill")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(13)
        .telosGlassCard(cornerRadius: 18, tint: .purple.opacity(0.10), interactive: true)
    }
}

// MARK: - 5. Declarative Custom Generative UI Card (Metrics, Structured Items, Interactive Prompt Actions)

struct InlineCustomGenUICard: View {
    let payload: GenerativeUIPayload
    @Bindable var store: TelosStore
    @State private var triggeredActionLabel: String?

    private var accentColor: Color {
        switch payload.accent?.lowercased() {
        case "cyan": return .cyan
        case "indigo": return .indigo
        case "purple": return .purple
        case "green": return .green
        case "amber": return .orange
        case "rose": return .pink
        default: return .blue
        }
    }

    private var iconSymbol: String {
        TelosIconResolver.symbol(iconHint: payload.icon ?? "sparkles", kind: "skill")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 9) {
                Image(systemName: iconSymbol)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(accentColor)
                    .frame(width: 30, height: 30)
                    .background(accentColor.opacity(0.15), in: RoundedRectangle(cornerRadius: 9, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    Text(payload.title ?? "动态面板")
                        .font(.subheadline.weight(.bold))
                    if let sub = payload.subtitle, !sub.isEmpty {
                        Text(sub)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }

                Spacer()

                if let badge = payload.badge, !badge.isEmpty {
                    Text(badge)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(accentColor)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(accentColor.opacity(0.14), in: Capsule())
                }
            }

            if let metrics = payload.metrics, !metrics.isEmpty {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                    ForEach(Array(metrics.enumerated()), id: \.offset) { _, m in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(m.label)
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                            Text(m.value)
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(.primary)
                            if let trend = m.trend, !trend.isEmpty {
                                Text(trend)
                                    .font(.caption2)
                                    .foregroundStyle(accentColor)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(9)
                        .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
            }

            if let items = payload.items, !items.isEmpty {
                VStack(spacing: 6) {
                    ForEach(Array(items.enumerated()), id: \.offset) { idx, item in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(alignment: .top) {
                                Text(item.label)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Text(item.value)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .multilineTextAlignment(.trailing)
                            }
                            if let hint = item.hint, !hint.isEmpty {
                                Text(hint)
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        if idx < items.count - 1 {
                            Divider()
                        }
                    }
                }
                .padding(10)
                .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            if let bodyText = payload.body, !bodyText.isEmpty {
                Text(bodyText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if let actions = payload.actions, !actions.isEmpty {
                TelosGlassCluster(spacing: 8) {
                    VStack(spacing: 7) {
                        ForEach(Array(actions.enumerated()), id: \.offset) { _, act in
                            Button(role: act.style == "destructive" ? .destructive : nil) {
                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                triggeredActionLabel = act.label
                                Task {
                                    _ = await store.sendMessage(text: act.prompt, drafts: [])
                                }
                            } label: {
                                HStack(spacing: 6) {
                                    if triggeredActionLabel == act.label {
                                        Image(systemName: "checkmark.circle.fill")
                                            .font(.caption)
                                    }
                                    Text(act.label)
                                        .font(.footnote.weight(.semibold))
                                }
                                .frame(maxWidth: .infinity)
                            }
                            .telosGlassButtonStyle(prominent: act.style == "primary")
                        }
                    }
                }
            }
        }
        .padding(14)
        .telosGlassCard(cornerRadius: 19, tint: accentColor.opacity(0.11), interactive: true)
    }
}

// MARK: - 6. Inline AI-Generated Space Card (Open Space App directly from Chat)

private struct InlineSpaceGenUICard: View {
    let snapshot: GenerativeUISpaceSnapshot
    let action: String?
    @Bindable var store: TelosStore

    private var liveSpace: TelosSpaceSummary? {
        store.spacesById[snapshot.id]
    }

    private var accentColor: Color {
        switch (liveSpace?.accent ?? snapshot.accent ?? "blue").lowercased() {
        case "cyan": return .cyan
        case "indigo": return .indigo
        case "purple": return .purple
        case "green": return .green
        case "amber": return .orange
        case "rose": return .pink
        default: return .blue
        }
    }

    private var iconName: String {
        TelosIconResolver.symbol(iconHint: liveSpace?.icon ?? snapshot.icon, kind: "space")
    }

    private var displayName: String {
        liveSpace?.name ?? snapshot.name
    }

    private var displaySummary: String? {
        let s = liveSpace?.summary ?? snapshot.summary ?? liveSpace?.description ?? snapshot.description
        return s?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? s : nil
    }

    private var displayVersion: Int {
        liveSpace?.version ?? snapshot.version ?? 1
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(alignment: .center, spacing: 10) {
                Image(systemName: iconName)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(accentColor)
                    .frame(width: 34, height: 34)
                    .background(accentColor.opacity(0.16), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(action == "updated" ? "已更新空间" : "已创建空间")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(accentColor)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(accentColor.opacity(0.14), in: Capsule())

                        Text("v\(displayVersion)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                    }
                    Text(displayName)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)
            }

            if let summary = displaySummary {
                Text(summary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }

            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                store.openSpace(snapshot.id)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "square.grid.2x2")
                        .font(.caption.weight(.semibold))
                    Text("打开空间")
                        .font(.footnote.weight(.semibold))
                }
                .frame(maxWidth: .infinity)
            }
            .telosGlassButtonStyle(prominent: true)
        }
        .padding(14)
        .telosGlassCard(cornerRadius: 19, tint: accentColor.opacity(0.12), interactive: true)
    }
}

// MARK: - 7. Inline Side Chat Card (Jump into Assistant-Created Side Chat)

private struct InlineSideChatGenUICard: View {
    let snapshot: GenerativeUISideChatSnapshot
    let badge: String?
    @Bindable var store: TelosStore

    private var liveSession: TelosSession? {
        store.sessions.first(where: { $0.id == snapshot.id })
    }

    private var isRemoved: Bool {
        !store.sessions.isEmpty && liveSession == nil
    }

    private var displayTitle: String {
        liveSession?.title ?? snapshot.title
    }

    private var latestPreview: String? {
        let msgs = store.messagesById.values
            .filter { $0.sessionId == snapshot.id && $0.intermediate != true && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            .sorted { $0.seq < $1.seq }
        if let last = msgs.last {
            return last.text.replacingOccurrences(of: "\n", with: " ")
        }
        let fallback = snapshot.preview?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return fallback.isEmpty ? nil : fallback
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(alignment: .center, spacing: 10) {
                Image(systemName: "bubble.left.and.bubble.right.fill")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(isRemoved ? Color.secondary : Color.indigo)
                    .frame(width: 34, height: 34)
                    .background((isRemoved ? Color.secondary : Color.indigo).opacity(0.16), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(isRemoved ? "旁聊已删除" : (badge ?? "已创建旁聊"))
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(isRemoved ? Color.secondary : Color.indigo)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background((isRemoved ? Color.secondary : Color.indigo).opacity(0.14), in: Capsule())

                        Text("平行对话")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Text(displayTitle)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(isRemoved ? Color.secondary : Color.primary)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)
            }

            if let preview = latestPreview {
                Text(preview)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }

            if !isRemoved {
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    store.selectSession(snapshot.id)
                    store.selectedTab = .chat
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.turn.down.right")
                            .font(.caption.weight(.semibold))
                        Text(store.activeSession?.id == snapshot.id ? "当前正在此旁聊" : "进入旁聊")
                            .font(.footnote.weight(.semibold))
                    }
                    .frame(maxWidth: .infinity)
                }
                .telosGlassButtonStyle(prominent: store.activeSession?.id != snapshot.id)
            }
        }
        .padding(14)
        .telosGlassCard(cornerRadius: 19, tint: Color.indigo.opacity(0.12), interactive: !isRemoved)
    }
}

