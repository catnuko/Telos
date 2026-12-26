import SwiftUI

struct CapabilitiesTabView: View {
    @Bindable var store: TelosStore
    @State private var editingResource: TelosResource?

    private let preferredKindOrder = ["model", "api_key", "device", "skill", "mcp", "database", "webhook", "bookmark", "dataset", "prompt_template", "cloud_storage", "tool", "agent"]

    private var dynamicCategoryGroups: [(key: String, title: String, items: [TelosResource])] {
        var buckets: [String: [TelosResource]] = [:]
        for res in store.orderedResources {
            buckets[res.kind, default: []].append(res)
        }
        let sortedKeys = buckets.keys.sorted { a, b in
            let ia = preferredKindOrder.firstIndex(of: a) ?? Int.max
            let ib = preferredKindOrder.firstIndex(of: b) ?? Int.max
            if ia != ib { return ia < ib }
            return a.localizedStandardCompare(b) == .orderedAscending
        }
        return sortedKeys.compactMap { key in
            guard let items = buckets[key], let first = items.first else { return nil }
            return (key: key, title: first.kindLabel, items: items)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                resourcesListContent
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background { LiquidAmbientBackdrop() }
            .navigationTitle("资源")
            .navigationBarTitleDisplayMode(.large)
            .refreshable {
                await store.refreshSettings()
            }
            .sheet(item: $editingResource) { res in
                ResourceEditorSheet(store: store, resource: res)
            }
        }
    }

    @ViewBuilder
    private var resourcesListContent: some View {
        if store.orderedResources.isEmpty {
            Section {
                ContentUnavailableView(
                    "资源库初始为空",
                    systemImage: "cube.transparent",
                    description: Text("在和 \(store.assistantName) 对话时，助手可动态创建任意类型的资源并弹出卡片征求你确认；确认后自动按动态分类沉淀到这里。")
                )
                .padding(.vertical, 8)
            }

            Section("支持开放式动态资源类型") {
                unifiedKindHintRow(
                    icon: "cpu.fill",
                    color: .indigo,
                    title: "单元模型的资源",
                    subtitle: "翻译、视觉、代码等专用模型接口与调用说明"
                )
                unifiedKindHintRow(
                    icon: "key.fill",
                    color: Color(red: 0.92, green: 0.62, blue: 0.12),
                    title: "API Key",
                    subtitle: "保险箱加密保存，自动按环境变量安全注入脚本"
                )
                unifiedKindHintRow(
                    icon: "desktopcomputer",
                    color: .cyan,
                    title: "远程电脑设备的资源",
                    subtitle: "NAS、云服务器或远程主机连接说明与跨设备节点"
                )
                unifiedKindHintRow(
                    icon: "sparkles",
                    color: .purple,
                    title: "技能以及工作流处理方法",
                    subtitle: "值得长期复用的分步 SOP 与处理经验"
                )
                unifiedKindHintRow(
                    icon: "plus.square.on.square",
                    color: .teal,
                    title: "任意自定义新类型（随对话动态生成）",
                    subtitle: "如数据库连接、通知机器人、常用站点、数据集、提示词模板等，自动生成专属分类与字段"
                )
            }
        } else {
            ForEach(dynamicCategoryGroups, id: \.key) { group in
                Section(group.title) {
                    ForEach(group.items) { res in
                        resourceRow(res)
                    }
                }
            }
        }
    }

    private func unifiedKindHintRow(icon: String, color: Color, title: String, subtitle: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon)
                .font(.body.weight(.semibold))
                .foregroundStyle(color)
                .frame(width: 28, height: 28)
                .background(color.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))

            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }

    private func resourceRow(_ res: TelosResource) -> some View {
        Button {
            editingResource = res
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Image(systemName: res.symbolName)
                        .foregroundStyle(res.online ? Color.accentColor : .secondary)
                    Text(res.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                    Spacer()
                    let needsHost = !store.isPaired && (res.kind == "device" || res.id.hasPrefix("dev-"))
                    Circle()
                        .fill(needsHost ? Color.orange.opacity(0.8) : (res.online ? Color.green : Color.secondary.opacity(0.4)))
                        .frame(width: 7, height: 7)
                    Text(needsHost ? "需连电脑" : (res.online ? "启用" : "停用"))
                        .font(.caption2)
                        .foregroundStyle(needsHost ? Color.orange : Color.secondary)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }

                if !res.description.isEmpty {
                    Text(res.description)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }

                let fieldPairs = (res.fields ?? [:]).sorted { $0.key < $1.key }
                if !fieldPairs.isEmpty || (res.envName != nil && !(res.envName ?? "").isEmpty) || (res.hasSecret == true) || !res.tags.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(fieldPairs.prefix(3), id: \.key) { pair in
                                Text("\(pair.key): \(pair.value)")
                                    .font(.caption2)
                                    .foregroundStyle(.primary.opacity(0.82))
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color.indigo.opacity(0.11), in: Capsule())
                            }
                            if let env = res.envName, !env.isEmpty {
                                Text("$\(env)")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.cyan)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color.cyan.opacity(0.12), in: Capsule())
                            }
                            if res.hasSecret == true {
                                Label(res.secretMask ?? "已加密", systemImage: "lock.fill")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color.secondary.opacity(0.12), in: Capsule())
                            }
                            ForEach(res.tags.prefix(3), id: \.self) { tag in
                                Text(tag)
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color(.tertiarySystemFill), in: Capsule())
                            }
                        }
                    }
                }
            }
            .padding(.vertical, 3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) {
                Task { await store.deleteResource(res) }
            } label: {
                Label("删除", systemImage: "trash")
            }

            Button {
                editingResource = res
            } label: {
                Label("编辑", systemImage: "slider.horizontal.3")
            }
            .tint(.blue)
        }
    }
}

struct EditableFieldPair: Identifiable, Equatable {
    let id = UUID()
    var key: String
    var value: String
}

struct ResourceEditorSheet: View {
    @Bindable var store: TelosStore
    let resource: TelosResource
    @Environment(\.dismiss) private var dismiss

    @State private var kind: String
    @State private var categoryLabel: String
    @State private var iconHint: String
    @State private var fieldRows: [EditableFieldPair]
    @State private var name: String
    @State private var descriptionText: String
    @State private var contentText: String
    @State private var envName: String
    @State private var newSecret: String = ""
    @State private var clearExistingSecret = false
    @State private var tagsText: String
    @State private var online: Bool
    @State private var needsApproval: Bool
    @State private var isSaving = false
    @State private var confirmDelete = false

    private let quickPresets: [(kind: String, label: String, icon: String)] = [
        ("model", "单元模型的资源", "cpu"),
        ("api_key", "API Key", "key"),
        ("device", "远程电脑设备的资源", "desktop"),
        ("skill", "技能以及工作流处理方法", "sparkles"),
        ("database", "数据库连接", "database"),
        ("webhook", "通知与机器人", "bell"),
        ("bookmark", "站点与账号入口", "globe"),
    ]

    init(store: TelosStore, resource: TelosResource) {
        self.store = store
        self.resource = resource
        _kind = State(initialValue: resource.kind)
        _categoryLabel = State(initialValue: resource.kindLabel)
        _iconHint = State(initialValue: resource.icon ?? "")
        let sortedFields = (resource.fields ?? [:])
            .sorted { $0.key < $1.key }
            .map { EditableFieldPair(key: $0.key, value: $0.value) }
        _fieldRows = State(initialValue: sortedFields)
        _name = State(initialValue: resource.name)
        _descriptionText = State(initialValue: resource.description)
        _contentText = State(initialValue: resource.content ?? "")
        _envName = State(initialValue: resource.envName ?? "")
        _tagsText = State(initialValue: resource.tags.joined(separator: ", "))
        _online = State(initialValue: resource.online)
        _needsApproval = State(initialValue: resource.needsApproval)
    }

    private var isManagedExternalConnector: Bool {
        resource.id.hasPrefix("mcp-") || resource.kind == "mcp"
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("动态分类与基本信息") {
                    if !isManagedExternalConnector {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(quickPresets, id: \.kind) { preset in
                                    let selected = kind == preset.kind
                                    Button {
                                        kind = preset.kind
                                        categoryLabel = preset.label
                                        iconHint = preset.icon
                                    } label: {
                                        Label(preset.label, systemImage: TelosIconResolver.symbol(iconHint: preset.icon, kind: preset.kind))
                                            .font(.caption.weight(.medium))
                                            .foregroundStyle(selected ? .white : .primary)
                                            .padding(.horizontal, 10)
                                            .padding(.vertical, 6)
                                            .background(selected ? Color.accentColor : Color(.tertiarySystemFill), in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            .padding(.vertical, 2)
                        }

                        TextField("分类显示名（如 数据库连接 / 提示词模板）", text: $categoryLabel)
                        TextField("类型英文标识（如 database / webhook）", text: $kind)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(.subheadline.monospaced())
                    } else {
                        LabeledContent("资源分类", value: resource.kindLabel)
                    }

                    TextField("资源名称", text: $name)
                    TextField("用途说明", text: $descriptionText, axis: .vertical)
                        .lineLimit(2...4)
                }

                Section {
                    ForEach($fieldRows) { $row in
                        HStack(spacing: 8) {
                            TextField("属性名", text: $row.key)
                                .frame(width: 96)
                                .font(.footnote.weight(.semibold))
                            Divider()
                            TextField("属性值", text: $row.value)
                                .font(.footnote.monospaced())
                            Button(role: .destructive) {
                                fieldRows.removeAll { $0.id == row.id }
                            } label: {
                                Image(systemName: "minus.circle.fill")
                                    .foregroundStyle(.red.opacity(0.8))
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    Button {
                        fieldRows.append(EditableFieldPair(key: "", value: ""))
                    } label: {
                        Label("添加动态字段", systemImage: "plus.circle")
                            .font(.footnote.weight(.medium))
                    }
                } header: {
                    Text("动态结构化字段")
                } footer: {
                    Text("不同类型的资源可自由保存专属键值属性（如主机地址、端口、库名、模型 ID 等）。")
                }

                Section {
                    TextField("环境变量名（如 DEEPSEEK_API_KEY）", text: $envName)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.subheadline.monospaced())

                    if resource.hasSecret == true && !clearExistingSecret {
                        HStack {
                            Label("当前密钥：\(resource.secretMask ?? "已加密保存")", systemImage: "lock.shield.fill")
                                .font(.caption.monospaced())
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button("清除", role: .destructive) {
                                clearExistingSecret = true
                                newSecret = ""
                            }
                            .font(.caption)
                        }
                    } else if clearExistingSecret {
                        HStack {
                            Text("保存后将清除已存储的加密密钥")
                                .font(.caption)
                                .foregroundStyle(.red)
                            Spacer()
                            Button("撤销") {
                                clearExistingSecret = false
                            }
                            .font(.caption)
                        }
                    }

                    SecureField(resource.hasSecret == true ? "输入新密钥以替换（留空保持不变）" : "可选：输入要加密保存的 API Key / 密码", text: $newSecret)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("环境变量与加密凭据")
                } footer: {
                    Text("密钥加密保存在电脑端保险箱中，启用状态下会自动注入终端环境供脚本通过 $环境变量名 安全调用。")
                }

                Section {
                    TextEditor(text: $contentText)
                        .font(.footnote.monospaced())
                        .frame(minHeight: 130)
                } header: {
                    Text(kind == "skill" ? "工作流 SOP 与处理方法" : "详细配置 / 调用说明")
                }

                Section("标签与状态") {
                    TextField("标签（逗号分隔）", text: $tagsText)
                    Toggle("启用该资源", isOn: $online)
                    Toggle("敏感操作需审批", isOn: $needsApproval)
                }

                Section {
                    Button(role: .destructive) {
                        confirmDelete = true
                    } label: {
                        HStack {
                            Spacer()
                            Label("删除该资源", systemImage: "trash")
                            Spacer()
                        }
                    }
                }
            }
            .navigationTitle("编辑资源")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task { await save() }
                    }
                    .disabled(isSaving || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || descriptionText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .alert("确认删除「\(resource.name)」？", isPresented: $confirmDelete) {
                Button("取消", role: .cancel) {}
                Button("删除", role: .destructive) {
                    Task {
                        await store.deleteResource(resource)
                        dismiss()
                    }
                }
            } message: {
                Text("删除后该资源及其关联的加密凭据将从统一资源库中移除。")
            }
        }
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }

        let parsedTags = tagsText
            .split(whereSeparator: { $0 == "," || $0 == "，" })
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }

        var dict: [String: String] = [:]
        for row in fieldRows {
            let k = row.key.trimmingCharacters(in: .whitespacesAndNewlines)
            let v = row.value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !k.isEmpty && !v.isEmpty {
                dict[k] = v
            }
        }

        var secretField: String? = nil
        let trimmedSecret = newSecret.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedSecret.isEmpty {
            secretField = trimmedSecret
        } else if clearExistingSecret {
            secretField = ""
        }

        let cleanKind = kind.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanCat = categoryLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanIcon = iconHint.trimmingCharacters(in: .whitespacesAndNewlines)

        let payload = PatchResourcePayload(
            kind: !isManagedExternalConnector && !cleanKind.isEmpty ? cleanKind : nil,
            categoryLabel: !isManagedExternalConnector ? cleanCat : nil,
            icon: !isManagedExternalConnector ? cleanIcon : nil,
            fields: dict,
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            description: descriptionText.trimmingCharacters(in: .whitespacesAndNewlines),
            content: contentText,
            envName: envName.trimmingCharacters(in: .whitespacesAndNewlines),
            secret: secretField,
            tags: parsedTags,
            online: online,
            needsApproval: needsApproval
        )

        if await store.updateResource(resource, payload: payload) {
            dismiss()
        }
    }
}
