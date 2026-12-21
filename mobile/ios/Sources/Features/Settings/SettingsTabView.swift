import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

struct SettingsTabView: View {
    @Bindable var store: TelosStore
    @State private var showScanner: Bool = false
    @State private var showPairQRSheet: Bool = false
    @State private var editingModel: ModelEditorTarget?
    @State private var editingExternal: ExternalEditorTarget?
    @State private var showTunnelConfigSheet: Bool = false
    @State private var showPasscodeConfigSheet: Bool = false

    struct ModelEditorTarget: Identifiable {
        let id: String
        let existing: ModelEndpointView?
    }

    struct ExternalEditorTarget: Identifiable {
        let id: String
        let existing: ExternalServerView?
    }

    var body: some View {
        NavigationStack {
            List {
                connectionSection
                modelsSection
                externalSection
                guardrailsSection
                devicesSection
                hostInfoSection
            }
            .listStyle(.insetGrouped)
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .refreshable {
                await store.refreshSettings()
                await store.refreshDevices()
                await store.syncLatestRoutesQuietly()
            }
            .task {
                await store.refreshSettings()
                await store.refreshDevices()
            }
            .sheet(isPresented: $showScanner) {
                QRScannerSheet { scanned in
                    showScanner = false
                    Task {
                        if let err = await store.connectWithScanOrInput(scanned) {
                            store.showToast(level: "error", text: err)
                        }
                    }
                }
            }
            .sheet(isPresented: $showPairQRSheet) {
                GeneratePairQRSheet(store: store)
            }
            .sheet(item: $editingModel) { target in
                ModelEndpointEditorSheet(existing: target.existing, store: store)
            }
            .sheet(item: $editingExternal) { target in
                ExternalServerEditorSheet(existing: target.existing, store: store)
            }
            .sheet(isPresented: $showTunnelConfigSheet) {
                RemoteTunnelSettingsSheet(store: store)
            }
            .sheet(isPresented: $showPasscodeConfigSheet) {
                PasscodeSettingsSheet(store: store)
            }
        }
    }

    // MARK: - 1. Connection & Multi-Route Priority

    @ViewBuilder
    private var connectionSection: some View {
        Section {
            HStack(spacing: 12) {
                Circle()
                    .fill(store.wsConnected ? Color.green : Color.orange)
                    .frame(width: 10, height: 10)
                VStack(alignment: .leading, spacing: 3) {
                    Text(store.activeRoute?.label ?? "当前服务端")
                        .font(.subheadline.weight(.semibold))
                    Text(store.activeOrigin)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                Button("优选") {
                    Task {
                        await store.reprobeAndSwitchIfBetter(forceReconnect: true)
                    }
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.bordered)
                .controlSize(.small)
            }

            if store.savedRoutes.count > 1 {
                DisclosureGroup("已记忆自动切换通道 (\(store.savedRoutes.count))") {
                    ForEach(store.savedRoutes.sorted { ($0.tierRank, $0.priority) < ($1.tierRank, $1.priority) }) { route in
                        Button {
                            Task { await store.switchManually(to: route) }
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(route.label)
                                        .font(.footnote.weight(.medium))
                                        .foregroundStyle(.primary)
                                    Text(route.url)
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                if route.url == store.activeOrigin {
                                    Image(systemName: "checkmark.circle.fill")
                                        .foregroundStyle(.green)
                                }
                            }
                        }
                    }
                }
            }

            Button {
                showTunnelConfigSheet = true
            } label: {
                HStack {
                    Label("公网隧道与远程中继配置", systemImage: "network")
                    Spacer()
                    Text(remoteStatusSummary)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Image(systemName: "chevron.right")
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }
            }
            .foregroundStyle(.primary)

            Button {
                showPairQRSheet = true
            } label: {
                Label("生成多通道配对二维码（供其他设备扫码）", systemImage: "qrcode")
            }

            Button {
                showScanner = true
            } label: {
                Label("扫描二维码切换其他电脑", systemImage: "qrcode.viewfinder")
            }
        } header: {
            Text("连接通道（局域网 → Tailscale → 公网隧道 → 远程中继）")
        }
    }

    private var remoteStatusSummary: String {
        guard let s = store.settings else { return "查看" }
        let hasPub = !s.publicUrl.trimmingCharacters(in: .whitespaces).isEmpty
        let hasRelay = s.relay.enabled
        if hasPub && hasRelay { return "隧道优先 + 中继热备" }
        if hasPub { return "公网隧道已开启" }
        if hasRelay { return "远程中继已开启" }
        return "仅局域网"
    }

    // MARK: - 2. Brain & Model Pool

    @ViewBuilder
    private var modelsSection: some View {
        Section {
            if let s = store.settings {
                if !s.models.isEmpty {
                    Picker(
                        "默认主力模型",
                        selection: Binding(
                            get: { s.defaultModelId ?? s.models.first?.id ?? "" },
                            set: { nextId in
                                Task { _ = await store.applySettingsPatch(SettingsPatch(defaultModelId: nextId)) }
                            }
                        )
                    ) {
                        ForEach(s.models.filter(\.enabled)) { m in
                            Text("\(m.name) (\(m.model))").tag(m.id)
                        }
                    }
                }

                ForEach(s.models) { item in
                    Button {
                        editingModel = ModelEditorTarget(id: item.id, existing: item)
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(item.name)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(.primary)
                                    Text(item.protocolType.uppercased())
                                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 2)
                                        .background(Color.secondary.opacity(0.15), in: Capsule())
                                }
                                Text(item.model)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if s.defaultModelId == item.id {
                                Text("默认")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(Color.accentColor)
                            }
                            Image(systemName: "chevron.right")
                                .font(.caption)
                                .foregroundStyle(.tertiary)
                        }
                    }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) {
                            deleteModelEndpoint(item.id)
                        } label: {
                            Label("删除", systemImage: "trash")
                        }
                    }
                }
            }

            Button {
                editingModel = ModelEditorTarget(id: "new", existing: nil)
            } label: {
                Label("添加模型接口（OpenAI / Anthropic 兼容）", systemImage: "plus.circle")
            }
        } header: {
            Text("大脑与模型资源池")
        }
    }

    // MARK: - 3. External MCP & Remote Devices

    @ViewBuilder
    private var externalSection: some View {
        Section("外部 MCP 服务与远程电脑") {
            if let s = store.settings {
                ForEach(s.externalServers) { srv in
                    Button {
                        editingExternal = ExternalEditorTarget(id: srv.id, existing: srv)
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(srv.name)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.primary)
                                Text("\(srv.url) · \(srv.tools.count) 个工具")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Circle()
                                .fill(srv.enabled ? Color.green : Color.secondary.opacity(0.4))
                                .frame(width: 8, height: 8)
                        }
                    }
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) {
                            deleteExternalServer(srv.id)
                        } label: {
                            Label("删除", systemImage: "trash")
                        }
                    }
                }
            }

            Button {
                editingExternal = ExternalEditorTarget(id: "new-ext", existing: nil)
            } label: {
                Label("添加外部 MCP 服务或远程电脑", systemImage: "plus.circle")
            }
        }
    }

    // MARK: - 4. Budget & Approval Guardrails

    @ViewBuilder
    private var guardrailsSection: some View {
        Section("预算护栏与权限安全") {
            Picker(
                "算力预算档位",
                selection: Binding(
                    get: { store.settings?.budgetPreset ?? store.meta?.budgetPreset ?? .balanced },
                    set: { preset in
                        Task { _ = await store.applySettingsPatch(SettingsPatch(budgetPreset: preset)) }
                    }
                )
            ) {
                ForEach(BudgetPreset.allCases) { p in
                    Text(p.label).tag(p)
                }
            }

            Picker(
                "敏感操作审批策略",
                selection: Binding(
                    get: { store.settings?.approval ?? store.meta?.approval ?? "ask" },
                    set: { next in
                        Task { _ = await store.applySettingsPatch(SettingsPatch(approval: next)) }
                    }
                )
            ) {
                Text("写操作与执行命令前需批准 (ask)").tag("ask")
                Text("全部自动放行 (auto)").tag("auto")
            }

            if let s = store.settings {
                Stepper(
                    "单轮最大推理步数：\(s.maxSteps)",
                    value: Binding(
                        get: { s.maxSteps },
                        set: { val in
                            Task { _ = await store.applySettingsPatch(SettingsPatch(maxSteps: val)) }
                        }
                    ),
                    in: 4...40,
                    step: 2
                )
            }

            Button {
                showPasscodeConfigSheet = true
            } label: {
                HStack {
                    Label("远程访问口令保护", systemImage: "key.fill")
                        .foregroundStyle(.primary)
                    Spacer()
                    Text(store.settings?.accessTokenEnabled == true ? "已启用" : "未设置")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Image(systemName: "chevron.right")
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }
            }
        }
    }

    // MARK: - 5. Connected Devices

    @ViewBuilder
    private var devicesSection: some View {
        if !store.connectedDevices.isEmpty {
            Section("当前已连接终端 (\(store.connectedDevices.count))") {
                ForEach(store.connectedDevices) { dev in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(dev.name)
                                    .font(.subheadline.weight(.medium))
                                if dev.isCurrent {
                                    Text("本机")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(Color.accentColor)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 1)
                                        .background(Color.accentColor.opacity(0.14), in: Capsule())
                                }
                            }
                            Text("\(dev.ip) · \(dev.online ? "在线" : "最近活跃")")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                    }
                    .swipeActions(edge: .trailing) {
                        if !dev.isCurrent {
                            Button(role: .destructive) {
                                Task { await store.kickDevice(dev.id) }
                            } label: {
                                Label("移除并吊销", systemImage: "person.slash.fill")
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - 6. Host Info & Disconnect

    @ViewBuilder
    private var hostInfoSection: some View {
        Section("关于与工作区") {
            if let s = store.settings {
                LabeledContent("守护进程版本", value: "v\(s.version)")
                LabeledContent("凭证保险箱", value: s.vaultBackend)
                VStack(alignment: .leading, spacing: 4) {
                    Text("电脑工作区路径")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Text(s.workspace)
                        .font(.caption2.monospaced())
                        .textSelection(.enabled)
                }
            }

            Button(role: .destructive) {
                store.disconnectHost()
            } label: {
                Label("断开当前电脑连接", systemImage: "rectangle.portrait.and.arrow.right")
            }
        }
    }

    private func deleteModelEndpoint(_ id: String) {
        guard let s = store.settings else { return }
        let remaining = s.models
            .filter { $0.id != id }
            .map {
                ModelEndpointInput(
                    id: $0.id,
                    name: $0.name,
                    protocolType: $0.protocolType,
                    baseUrl: $0.baseUrl,
                    apiKey: nil,
                    model: $0.model,
                    tier: $0.tier,
                    enabled: $0.enabled,
                    availableModels: $0.availableModels
                )
            }
        Task { _ = await store.applySettingsPatch(SettingsPatch(models: remaining)) }
    }

    private func deleteExternalServer(_ id: String) {
        guard let s = store.settings else { return }
        let remaining = s.externalServers
            .filter { $0.id != id }
            .map {
                ExternalServerInput(
                    id: $0.id,
                    kind: $0.kind,
                    name: $0.name,
                    description: $0.description,
                    url: $0.url,
                    bearerToken: nil,
                    costTier: $0.costTier,
                    needsApproval: $0.needsApproval,
                    enabled: $0.enabled
                )
            }
        Task { _ = await store.applySettingsPatch(SettingsPatch(externalServers: remaining)) }
    }
}

// MARK: - Remote Tunnel & Telos Relay Configuration Sheet

private struct RemoteTunnelSettingsSheet: View {
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var lanEnabled: Bool = true
    @State private var publicUrl: String = ""
    @State private var relayEnabled: Bool = false
    @State private var relayServerUrl: String = ""
    @State private var relayAuthToken: String = ""
    @State private var saving: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section("1. 局域网监听") {
                    Toggle("允许局域网与 Tailscale 设备直连", isOn: $lanEnabled)
                }

                Section {
                    TextField("https://telos-home.example.com", text: $publicUrl)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.footnote.monospaced())
                } header: {
                    Text("2. 公网 HTTPS 隧道（远程首选 · Priority 30）")
                } footer: {
                    Text("绑定 Cloudflare Named Tunnel 或 Caddy 反代域名；出门在外优先走此通道。")
                }

                Section {
                    Toggle("启用 Telos Relay 远程中继（互为备份）", isOn: $relayEnabled)
                    TextField("https://relay.129-225-153-216.sslip.io", text: $relayServerUrl)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.footnote.monospaced())
                    SecureField("私有中继口令（可选，留空保持不变）", text: $relayAuthToken)
                    if let pubRelay = store.settings?.relay.publicRelayUrl, !pubRelay.isEmpty {
                        LabeledContent("分配子域名") {
                            Text(pubRelay)
                                .font(.caption2.monospaced())
                                .lineLimit(1)
                        }
                    }
                } header: {
                    Text("3. Telos Relay 远程中继（热备兜底 · Priority 40）")
                } footer: {
                    Text("与公网隧道同时开启时互为热备：公网隧道不可达时自动无感切至中继。")
                }
            }
            .navigationTitle("远程通道配置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "保存中…" : "保存") {
                        Task {
                            saving = true
                            var patch = SettingsPatch(
                                lanEnabled: lanEnabled,
                                publicUrl: publicUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                                relayEnabled: relayEnabled,
                                relayServerUrl: relayServerUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                            )
                            if !relayAuthToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                patch.relayAuthToken = relayAuthToken.trimmingCharacters(in: .whitespacesAndNewlines)
                            }
                            let ok = await store.applySettingsPatch(patch)
                            await store.syncLatestRoutesQuietly()
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving)
                }
            }
            .onAppear {
                if let s = store.settings {
                    lanEnabled = s.lanEnabled
                    publicUrl = s.publicUrl
                    relayEnabled = s.relay.enabled
                    relayServerUrl = s.relay.relayServerUrl
                }
            }
        }
    }
}

// MARK: - Model Endpoint Native Editor (with Gateway Model Discovery & Connectivity Test)

private struct ModelEndpointEditorSheet: View {
    let existing: ModelEndpointView?
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss

    @State private var name: String = ""
    @State private var protocolType: String = "openai"
    @State private var baseUrl: String = "https://api.openai.com/v1"
    @State private var apiKey: String = ""
    @State private var model: String = ""
    @State private var tier: String = "balanced"
    @State private var enabled: Bool = true
    @State private var discovered: [DiscoveredModelOption] = []
    @State private var busyAction: String?
    @State private var statusNote: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("接口协议与地址") {
                    Picker("协议", selection: $protocolType) {
                        Text("OpenAI 兼容").tag("openai")
                        Text("Anthropic 兼容").tag("anthropic")
                    }
                    .pickerStyle(.segmented)

                    TextField("显示名称（如 本地网关 / DeepSeek）", text: $name)
                    TextField("Base URL", text: $baseUrl)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.footnote.monospaced())
                    SecureField(existing?.hasApiKey == true ? "已保存密钥（\(existing!.apiKeyMask)，留空不改）" : "API Key", text: $apiKey)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }

                Section("模型选择与档位") {
                    TextField("模型 ID（如 gpt-4o / claude-sonnet-4）", text: $model)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.footnote.monospaced())

                    Button {
                        Task { await discoverModels() }
                    } label: {
                        HStack {
                            Label("从网关自动拉取可用模型列表", systemImage: "arrow.triangle.2.circlepath")
                            Spacer()
                            if busyAction == "discover" { ProgressView() }
                        }
                    }
                    .disabled(busyAction != nil)

                    if !discovered.isEmpty {
                        Picker("选择已发现模型 (\(discovered.count))", selection: $model) {
                            ForEach(discovered) { opt in
                                Text(opt.label).tag(opt.id)
                            }
                        }
                    }

                    Picker("算力档位", selection: $tier) {
                        Text("轻量高速 (fast)").tag("fast")
                        Text("主力均衡 (balanced)").tag("balanced")
                        Text("深度推理 (strong)").tag("strong")
                    }

                    Toggle("启用该模型接口", isOn: $enabled)
                }

                Section {
                    Button {
                        Task { await testConnection() }
                    } label: {
                        HStack {
                            Label("测试模型连通性", systemImage: "bolt.horizontal.circle")
                            Spacer()
                            if busyAction == "test" { ProgressView() }
                        }
                    }
                    .disabled(busyAction != nil || model.trimmingCharacters(in: .whitespaces).isEmpty)

                    if let statusNote {
                        Text(statusNote)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle(existing == nil ? "添加模型接口" : "编辑模型接口")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task { await saveModel() }
                    }
                    .disabled(busyAction != nil || model.trimmingCharacters(in: .whitespaces).isEmpty || baseUrl.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .onAppear {
                if let ex = existing {
                    name = ex.name
                    protocolType = ex.protocolType
                    baseUrl = ex.baseUrl
                    model = ex.model
                    tier = ex.tier
                    enabled = ex.enabled
                    discovered = ex.availableModels
                }
            }
        }
    }

    private func discoverModels() async {
        guard let api = store.api else { return }
        struct Body: Encodable {
            let `protocol`: String
            let baseUrl: String
            let apiKey: String?
            let endpointId: String?
        }
        busyAction = "discover"
        defer { busyAction = nil }
        do {
            let res: ModelDiscoverResult = try await api.request(
                path: "/api/settings/models/discover",
                method: "POST",
                body: Body(
                    protocol: protocolType,
                    baseUrl: baseUrl,
                    apiKey: apiKey.isEmpty ? nil : apiKey,
                    endpointId: existing?.id
                )
            )
            if res.ok {
                discovered = res.models
                if model.isEmpty, let first = res.models.first {
                    model = first.id
                }
                statusNote = "成功发现 \(res.models.count) 个可用模型（\(Int(res.latencyMs))ms）"
            } else {
                statusNote = res.error ?? "未发现可用模型"
            }
        } catch {
            statusNote = error.localizedDescription
        }
    }

    private func testConnection() async {
        guard let api = store.api else { return }
        struct Body: Encodable {
            let `protocol`: String
            let baseUrl: String
            let apiKey: String?
            let endpointId: String?
            let model: String
        }
        busyAction = "test"
        defer { busyAction = nil }
        do {
            let res: ModelTestResult = try await api.request(
                path: "/api/settings/models/test",
                method: "POST",
                body: Body(
                    protocol: protocolType,
                    baseUrl: baseUrl,
                    apiKey: apiKey.isEmpty ? nil : apiKey,
                    endpointId: existing?.id,
                    model: model
                )
            )
            statusNote = res.ok ? "连通正常（\(Int(res.latencyMs))ms）：\(res.reply ?? "OK")" : "测试失败：\(res.error ?? "未知错误")"
        } catch {
            statusNote = error.localizedDescription
        }
    }

    private func saveModel() async {
        guard let s = store.settings else { return }
        busyAction = "save"
        var list = s.models.map {
            ModelEndpointInput(
                id: $0.id,
                name: $0.name,
                protocolType: $0.protocolType,
                baseUrl: $0.baseUrl,
                apiKey: nil,
                model: $0.model,
                tier: $0.tier,
                enabled: $0.enabled,
                availableModels: $0.availableModels
            )
        }
        let item = ModelEndpointInput(
            id: existing?.id,
            name: name.trimmingCharacters(in: .whitespaces).isEmpty ? model : name,
            protocolType: protocolType,
            baseUrl: baseUrl.trimmingCharacters(in: .whitespaces),
            apiKey: apiKey.isEmpty ? nil : apiKey,
            model: model.trimmingCharacters(in: .whitespaces),
            tier: tier,
            enabled: enabled,
            availableModels: discovered
        )
        if let ex = existing, let idx = list.firstIndex(where: { $0.id == ex.id }) {
            list[idx] = item
        } else {
            list.append(item)
        }
        let ok = await store.applySettingsPatch(SettingsPatch(models: list))
        busyAction = nil
        if ok { dismiss() }
    }
}

// MARK: - External MCP / Remote Device Editor Sheet

private struct ExternalServerEditorSheet: View {
    let existing: ExternalServerView?
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss

    @State private var kind: String = "mcp"
    @State private var name: String = ""
    @State private var descriptionText: String = ""
    @State private var url: String = ""
    @State private var bearerToken: String = ""
    @State private var needsApproval: Bool = true
    @State private var enabled: Bool = true
    @State private var statusNote: String?
    @State private var busy: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section("类型与连接地址") {
                    Picker("类型", selection: $kind) {
                        Text("外部 MCP 服务").tag("mcp")
                        Text("远程 Telos 电脑").tag("device")
                    }
                    .pickerStyle(.segmented)

                    TextField("名称（如 公司 Windows 电脑 / GitHub MCP）", text: $name)
                    TextField("Streamable HTTP 地址", text: $url)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.footnote.monospaced())
                    SecureField(existing?.hasToken == true ? "已保存 Bearer Token（留空保持不变）" : "Bearer Token（可选）", text: $bearerToken)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("用途描述（供主控模型理解调度）", text: $descriptionText)
                }

                Section("安全与状态") {
                    Toggle("调用前需要人工批准", isOn: $needsApproval)
                    Toggle("启用该连接", isOn: $enabled)

                    Button {
                        Task { await probeNow() }
                    } label: {
                        HStack {
                            Label("探测连通性并同步工具清单", systemImage: "antenna.radiowaves.left.and.right")
                            Spacer()
                            if busy { ProgressView() }
                        }
                    }
                    .disabled(busy || url.trimmingCharacters(in: .whitespaces).isEmpty)

                    if let statusNote {
                        Text(statusNote)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle(existing == nil ? "添加外部连接" : "编辑外部连接")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task { await saveExternal() }
                    }
                    .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty || url.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .onAppear {
                if let ex = existing {
                    kind = ex.kind
                    name = ex.name
                    descriptionText = ex.description
                    url = ex.url
                    needsApproval = ex.needsApproval
                    enabled = ex.enabled
                }
            }
        }
    }

    private func probeNow() async {
        guard let api = store.api else { return }
        struct Body: Encodable {
            let serverId: String?
            let url: String
            let bearerToken: String?
        }
        busy = true
        defer { busy = false }
        do {
            let res: ExternalServerProbeResult = try await api.request(
                path: "/api/settings/external/probe",
                method: "POST",
                body: Body(
                    serverId: existing?.id,
                    url: url.trimmingCharacters(in: .whitespaces),
                    bearerToken: bearerToken.isEmpty ? nil : bearerToken
                )
            )
            statusNote = res.ok ? "探测成功：共发现 \(res.tools.count) 个工具（\(Int(res.latencyMs))ms）" : "探测失败：\(res.error ?? "未知错误")"
            await store.refreshSettings()
        } catch {
            statusNote = error.localizedDescription
        }
    }

    private func saveExternal() async {
        guard let s = store.settings else { return }
        busy = true
        var list = s.externalServers.map {
            ExternalServerInput(
                id: $0.id,
                kind: $0.kind,
                name: $0.name,
                description: $0.description,
                url: $0.url,
                bearerToken: nil,
                costTier: $0.costTier,
                needsApproval: $0.needsApproval,
                enabled: $0.enabled
            )
        }
        let item = ExternalServerInput(
            id: existing?.id,
            kind: kind,
            name: name.trimmingCharacters(in: .whitespaces),
            description: descriptionText.trimmingCharacters(in: .whitespaces),
            url: url.trimmingCharacters(in: .whitespaces),
            bearerToken: bearerToken.isEmpty ? nil : bearerToken,
            costTier: "low",
            needsApproval: needsApproval,
            enabled: enabled
        )
        if let ex = existing, let idx = list.firstIndex(where: { $0.id == ex.id }) {
            list[idx] = item
        } else {
            list.append(item)
        }
        let ok = await store.applySettingsPatch(SettingsPatch(externalServers: list))
        busy = false
        if ok { dismiss() }
    }
}

// MARK: - Access Passcode Sheet

private struct PasscodeSettingsSheet: View {
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var passcode: String = ""
    @State private var saving: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section("更换或设置远程访问口令") {
                    SecureField("输入新口令", text: $passcode)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                if store.settings?.accessTokenEnabled == true {
                    Section {
                        Button(role: .destructive) {
                            Task {
                                saving = true
                                _ = await store.applySettingsPatch(SettingsPatch(accessToken: ""))
                                saving = false
                                dismiss()
                            }
                        } label: {
                            Text("关闭并清除访问口令（仅限安全局域网环境）")
                        }
                    }
                }
            }
            .navigationTitle("访问口令")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task {
                            saving = true
                            let ok = await store.applySettingsPatch(
                                SettingsPatch(accessToken: passcode.trimmingCharacters(in: .whitespacesAndNewlines))
                            )
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving || passcode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

// MARK: - Native CoreImage QR Generator Sheet

private struct GeneratePairQRSheet: View {
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var pairInfo: PairCodeResult?
    @State private var errorText: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 18) {
                if let pairInfo, let qrImg = makeQRImage(from: pairInfo.universalPairUrl) {
                    Image(uiImage: qrImg)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 220, height: 220)
                        .padding(16)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .shadow(color: .black.opacity(0.08), radius: 12, y: 4)

                    Text("全通道一码通用（5 分钟内单次有效）")
                        .font(.subheadline.weight(.semibold))

                    Text("按 局域网 → Tailscale → 公网隧道 → 远程中继 自动优选")
                        .font(.caption)
                        .foregroundStyle(.secondary)

                    Button {
                        UIPasteboard.general.string = pairInfo.universalPairUrl
                        store.showToast(level: "info", text: "已复制配对链接")
                    } label: {
                        Label("复制配对链接", systemImage: "doc.on.doc")
                    }
                    .buttonStyle(.bordered)
                } else if let errorText {
                    Text(errorText)
                        .font(.footnote)
                        .foregroundStyle(.red)
                } else {
                    ProgressView("正在生成配对二维码…")
                }
            }
            .padding(24)
            .navigationTitle("设备配对码")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                }
            }
            .task {
                guard let api = store.api else { return }
                do {
                    pairInfo = try await api.request(path: "/api/auth/pair-code", method: "POST")
                } catch {
                    errorText = error.localizedDescription
                }
            }
        }
    }

    private func makeQRImage(from string: String) -> UIImage? {
        let context = CIContext()
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(string.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        guard let cg = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}
