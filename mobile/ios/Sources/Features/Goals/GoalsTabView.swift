import SwiftUI

struct GoalsTabView: View {
    @Bindable var store: TelosStore
    @State private var mode: Mode = .tasks
    @State private var showCreateTask: Bool = false
    @State private var showCreateSchedule: Bool = false
    @State private var selectedTask: TelosTask?

    enum Mode: String, CaseIterable, Identifiable {
        case tasks = "目标任务"
        case schedules = "定时自动化"
        var id: String { rawValue }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("视图", selection: $mode) {
                    ForEach(Mode.allCases) { item in
                        Text(item.rawValue).tag(item)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)

                List {
                    if !store.pendingApprovals.isEmpty {
                        Section("待你审批 (\(store.pendingApprovals.count))") {
                            ForEach(store.pendingApprovals) { approval in
                                InlineApprovalCard(approval: approval, store: store)
                                    .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
                                    .listRowBackground(Color.clear)
                            }
                        }
                    }

                    if mode == .tasks {
                        tasksSection
                    } else {
                        schedulesSection
                    }
                }
                .listStyle(.insetGrouped)
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("目标与调度")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        if mode == .tasks {
                            showCreateTask = true
                        } else {
                            showCreateSchedule = true
                        }
                    } label: {
                        Image(systemName: "plus")
                    }
                }
            }
            .sheet(isPresented: $showCreateTask) {
                CreateTaskSheet(store: store)
            }
            .sheet(isPresented: $showCreateSchedule) {
                CreateScheduleSheet(store: store)
            }
            .sheet(item: $selectedTask) { task in
                TaskDetailSheet(task: task, store: store)
            }
        }
    }

    @ViewBuilder
    private var tasksSection: some View {
        if store.orderedTasks.isEmpty {
            Section {
                ContentUnavailableView(
                    "暂无执行中的目标",
                    systemImage: "checklist",
                    description: Text("在对话里直接吩咐复杂工作，或点击右上角 + 手动立项跟踪")
                )
                .padding(.vertical, 24)
            }
        } else {
            Section("全部任务 (\(store.orderedTasks.count))") {
                ForEach(store.orderedTasks) { task in
                    Button {
                        selectedTask = task
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                PhaseBadge(phase: task.phase, label: task.phaseLabel)
                                Text(task.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer()
                            }

                            Text(task.objective)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)

                            if let note = task.blockerNote, !note.isEmpty {
                                Label(note, systemImage: "exclamationmark.bubble.fill")
                                    .font(.caption2)
                                    .foregroundStyle(.orange)
                                    .lineLimit(2)
                            }

                            if let usage = task.usage {
                                HStack(spacing: 12) {
                                    Label("\(usage.steps) 步", systemImage: "shoeprints.fill")
                                    Label("\((usage.tokenIn + usage.tokenOut) / 1000)k tokens", systemImage: "bolt.horizontal.fill")
                                    Spacer()
                                    Text(Date(timeIntervalSince1970: task.updatedAt / 1000).formatted(date: .omitted, time: .shortened))
                                }
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                            }
                        }
                        .padding(.vertical, 3)
                    }
                    .swipeActions(edge: .trailing) {
                        if task.phase != "completed" && task.phase != "cancelled" {
                            Button {
                                Task { await store.updateTaskPhase(task, phase: "completed") }
                            } label: {
                                Label("标记完成", systemImage: "checkmark.circle")
                            }
                            .tint(.green)

                            Button(role: .destructive) {
                                Task { await store.updateTaskPhase(task, phase: "cancelled") }
                            } label: {
                                Label("取消", systemImage: "xmark.circle")
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var schedulesSection: some View {
        if store.orderedSchedules.isEmpty {
            Section {
                ContentUnavailableView(
                    "暂无定时追踪任务",
                    systemImage: "clock.badge.checkmark",
                    description: Text("即使锁屏离开，家里电脑也会按 Cron 定时唤醒助手巡检并汇报")
                )
                .padding(.vertical, 24)
            }
        } else {
            Section("后台定时计划 (\(store.orderedSchedules.count))") {
                ForEach(store.orderedSchedules) { item in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.name)
                                    .font(.subheadline.weight(.semibold))
                                Text(item.cron)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Toggle(
                                "",
                                isOn: Binding(
                                    get: { item.enabled },
                                    set: { val in Task { await store.toggleSchedule(item, enabled: val) } }
                                )
                            )
                            .labelsHidden()
                        }

                        Text(item.prompt)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)

                        HStack {
                            Text("已执行 \(item.runCount) 次 · 状态：\(item.lastStatus)")
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                            Spacer()
                            Button {
                                Task { await store.runScheduleNow(item) }
                            } label: {
                                Label("立即运行", systemImage: "play.fill")
                                    .font(.caption.weight(.medium))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.mini)
                        }
                    }
                    .padding(.vertical, 4)
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) {
                            Task { await store.deleteSchedule(item) }
                        } label: {
                            Label("删除", systemImage: "trash")
                        }
                    }
                }
            }
        }
    }
}

private struct PhaseBadge: View {
    let phase: String
    let label: String

    private var tintColor: Color {
        switch phase {
        case "running": return .blue
        case "blocked": return .orange
        case "completed": return .green
        case "cancelled": return .secondary
        default: return .purple
        }
    }

    var body: some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(tintColor)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(tintColor.opacity(0.14), in: Capsule())
    }
}

private struct TaskDetailSheet: View {
    let task: TelosTask
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section("目标概览") {
                    LabeledContent("状态", value: task.phaseLabel)
                    VStack(alignment: .leading, spacing: 6) {
                        Text("标题")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(task.title)
                            .font(.body.weight(.semibold))
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("详细目标")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(task.objective)
                            .font(.subheadline)
                            .textSelection(.enabled)
                    }
                }

                if let alloc = task.allocation {
                    Section("资源与预算分配") {
                        LabeledContent("模型档位", value: alloc.modelTier)
                        LabeledContent("最大步数", value: "\(alloc.maxSteps)")
                        if let rationale = alloc.rationale, !rationale.isEmpty {
                            Text(rationale)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                Section {
                    Button {
                        store.selectSession(task.sessionId)
                        store.selectedTab = .chat
                        dismiss()
                    } label: {
                        Label("跳转到所属对话查看详情", systemImage: "bubble.left.and.bubble.right.fill")
                    }

                    if task.phase != "completed" {
                        Button {
                            Task {
                                await store.updateTaskPhase(task, phase: "completed")
                                dismiss()
                            }
                        } label: {
                            Label("标记为已完成", systemImage: "checkmark.circle")
                        }
                    }
                }
            }
            .navigationTitle("任务详情")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }
}

private struct CreateTaskSheet: View {
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var title: String = ""
    @State private var objective: String = ""
    @State private var saving: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section("新建目标") {
                    TextField("任务标题（如：整理本周代码提交周报）", text: $title)
                    TextField("具体目标与验收标准…", text: $objective, axis: .vertical)
                        .lineLimit(3...8)
                }
            }
            .navigationTitle("新建目标")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("创建") {
                        Task {
                            saving = true
                            let ok = await store.createTask(title: title, objective: objective)
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving || title.trimmingCharacters(in: .whitespaces).isEmpty || objective.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}

private struct CreateScheduleSheet: View {
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var name: String = ""
    @State private var cron: String = "0 9 * * *"
    @State private var prompt: String = ""
    @State private var preset: BudgetPreset = .saver
    @State private var saving: Bool = false

    private let cronPresets: [(label: String, value: String)] = [
        ("每 30 分钟", "*/30 * * * *"),
        ("每小时整点", "0 * * * *"),
        ("每天早上 9:00", "0 9 * * *"),
        ("工作日早上 9:00", "0 9 * * 1-5"),
    ]

    var body: some View {
        NavigationStack {
            Form {
                Section("计划信息") {
                    TextField("名称（如：每日早报巡检）", text: $name)
                    TextField("Cron 表达式（如 0 9 * * *）", text: $cron)
                        .font(.subheadline.monospaced())
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(cronPresets, id: \.value) { item in
                                Button(item.label) { cron = item.value }
                                    .font(.caption)
                                    .buttonStyle(.bordered)
                            }
                        }
                    }
                }

                Section("执行指令与预算") {
                    TextField("到点后让助手执行的指令…", text: $prompt, axis: .vertical)
                        .lineLimit(3...7)
                    Picker("算力预算档位", selection: $preset) {
                        ForEach(BudgetPreset.allCases) { p in
                            Text(p.label).tag(p)
                        }
                    }
                }
            }
            .navigationTitle("新建定时任务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task {
                            saving = true
                            let ok = await store.createSchedule(name: name, prompt: prompt, cron: cron, budgetPreset: preset)
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving || name.trimmingCharacters(in: .whitespaces).isEmpty || prompt.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}
