import SwiftUI

struct CapabilitiesTabView: View {
    @Bindable var store: TelosStore
    @State private var section: Mode = .resources
    @State private var editingDoc: EditableDoc?
    @State private var showRenameAlert: Bool = false
    @State private var nicknameDraft: String = ""
    @State private var showNewRelationSheet: Bool = false

    enum Mode: String, CaseIterable, Identifiable {
        case resources = "统一资源池"
        case persona = "灵魂与记忆"
        var id: String { rawValue }
    }

    struct EditableDoc: Identifiable {
        let id: String
        let target: String
        let title: String
        let subtitle: String
        let initialContent: String
    }

    private let resourceKindOrder = ["model", "agent", "tool", "mcp", "device", "skill"]

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("能力模块", selection: $section) {
                    ForEach(Mode.allCases) { m in
                        Text(m.rawValue).tag(m)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)

                List {
                    if section == .resources {
                        resourcesListContent
                    } else {
                        personaListContent
                    }
                }
                .listStyle(.insetGrouped)
                .refreshable {
                    if section == .persona {
                        await store.refreshPersona()
                    } else {
                        await store.refreshSettings()
                    }
                }
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("能力与记忆")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if section == .persona {
                    ToolbarItem(placement: .primaryAction) {
                        Button {
                            showNewRelationSheet = true
                        } label: {
                            Image(systemName: "person.badge.plus")
                        }
                        .accessibilityLabel("新增人脉/群组档案")
                    }
                }
            }
            .task(id: section) {
                if section == .persona && store.persona == nil {
                    await store.refreshPersona()
                }
            }
            .sheet(item: $editingDoc) { doc in
                PersonaMarkdownEditorSheet(doc: doc, store: store)
            }
            .sheet(isPresented: $showNewRelationSheet) {
                NewRelationshipSheet(store: store)
            }
            .alert("修改助手昵称", isPresented: $showRenameAlert) {
                TextField("例如：小海豚", text: $nicknameDraft)
                Button("取消", role: .cancel) {}
                Button("保存") {
                    let clean = nicknameDraft
                    Task { _ = await store.updateAssistantName(clean) }
                }
            }
        }
    }

    @ViewBuilder
    private var resourcesListContent: some View {
        if store.orderedResources.isEmpty {
            Section {
                ContentUnavailableView(
                    "暂无已注册资源",
                    systemImage: "cpu",
                    description: Text("连接电脑端后将自动同步模型、内置工具、MCP 服务与远程设备")
                )
            }
        } else {
            ForEach(resourceKindOrder, id: \.self) { kind in
                let group = store.orderedResources.filter { $0.kind == kind }
                if !group.isEmpty {
                    Section(group.first?.kindLabel ?? kind) {
                        ForEach(group) { res in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    Image(systemName: res.symbolName)
                                        .foregroundStyle(res.online ? Color.accentColor : .secondary)
                                    Text(res.name)
                                        .font(.subheadline.weight(.semibold))
                                    Spacer()
                                    Circle()
                                        .fill(res.online ? Color.green : Color.secondary.opacity(0.4))
                                        .frame(width: 8, height: 8)
                                    Text(res.online ? "在线" : "离线")
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }

                                if !res.description.isEmpty {
                                    Text(res.description)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(2)
                                }

                                HStack {
                                    Toggle(
                                        "敏感操作需审批",
                                        isOn: Binding(
                                            get: { res.needsApproval },
                                            set: { next in
                                                Task { await store.patchResource(res, needsApproval: next) }
                                            }
                                        )
                                    )
                                    .font(.caption)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var personaListContent: some View {
        Section("助手身份") {
            Button {
                nicknameDraft = store.assistantName
                showRenameAlert = true
            } label: {
                HStack {
                    Label("助手称呼", systemImage: "sparkles")
                        .foregroundStyle(.primary)
                    Spacer()
                    Text(store.assistantName)
                        .foregroundStyle(.secondary)
                    Image(systemName: "pencil")
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }
            }
        }

        if let persona = store.persona {
            Section("核心灵魂与长期记忆档案") {
                ForEach(persona.files) { file in
                    Button {
                        editingDoc = EditableDoc(
                            id: file.key,
                            target: file.key,
                            title: file.title,
                            subtitle: file.subtitle,
                            initialContent: file.content
                        )
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(file.title)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.primary)
                                Text(file.subtitle)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Text("\(file.size) B")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.tertiary)
                            Image(systemName: "chevron.right")
                                .font(.caption)
                                .foregroundStyle(.tertiary)
                        }
                    }
                }
            }

            Section("人脉与协作群组档案") {
                if persona.relationships.isEmpty {
                    Text("暂无人脉或项目群组档案，点击右上角可新建")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(persona.relationships) { rel in
                        Button {
                            editingDoc = EditableDoc(
                                id: rel.target,
                                target: rel.target,
                                title: rel.title,
                                subtitle: rel.kind == "group" ? "协作群组档案" : "联系人档案",
                                initialContent: rel.content
                            )
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(rel.title)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.primary)
                                if !rel.summary.isEmpty {
                                    Text(rel.summary)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }
                        }
                        .swipeActions(edge: .trailing) {
                            Button(role: .destructive) {
                                Task { await store.deleteRelationship(target: rel.target) }
                            } label: {
                                Label("删除", systemImage: "trash")
                            }
                        }
                    }
                }
            }
        } else {
            Section {
                HStack {
                    Spacer()
                    ProgressView("正在加载记忆档案…")
                    Spacer()
                }
                .padding(.vertical, 16)
            }
        }
    }
}

private struct PersonaMarkdownEditorSheet: View {
    let doc: CapabilitiesTabView.EditableDoc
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

private struct NewRelationshipSheet: View {
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var kind: String = "person"
    @State private var name: String = ""
    @State private var content: String = ""
    @State private var saving: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section("档案类型与名称") {
                    Picker("类型", selection: $kind) {
                        Text("联系人").tag("person")
                        Text("群组 / 项目").tag("group")
                    }
                    .pickerStyle(.segmented)

                    TextField("名称标识（如 zhangsan 或 home-telos）", text: $name)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }

                Section("档案内容（Markdown）") {
                    TextEditor(text: $content)
                        .font(.footnote.monospaced())
                        .frame(minHeight: 160)
                }
            }
            .navigationTitle("新建关系档案")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let slug = name.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !slug.isEmpty else { return }
                        let target = "\(kind):\(slug)"
                        Task {
                            saving = true
                            let ok = await store.savePersonaTarget(
                                target: target,
                                content: content.isEmpty ? "# \(slug)\n" : content
                            )
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}
