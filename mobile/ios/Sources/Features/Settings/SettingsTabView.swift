import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

// MARK: - Settings navigation

private enum SettingsDestination: Hashable {
    case hostAndConnection
    case models
    case connectors
    case guardrails
    case browser
    case appearance
    case notifications
}

struct SettingsTabView: View {
    @Bindable var store: TelosStore
    @State private var navPath = NavigationPath()
    @AppStorage(MainChatAppearance.sizeKey) private var chatSize = MainChatAppearance.standard

    private var currentConnectionSummary: String {
        if !store.isPaired {
            return "仅手机本机"
        }
        if !store.wsConnected {
            return "重连中…"
        }
        return store.activeRoute?.shortBadge ?? "已连接"
    }

    private var connectionDotColor: Color {
        if !store.isPaired { return Color.gray.opacity(0.75) }
        return store.wsConnected ? Color.green : Color.orange
    }

    private var defaultModelSummary: String {
        guard let s = store.settings, !s.models.isEmpty else {
            return store.meta?.model ?? "未配置"
        }
        if let defId = s.defaultModelId,
           let matched = s.models.first(where: { $0.id == defId }) {
            return matched.model.isEmpty ? matched.name : matched.model
        }
        let first = s.models.first(where: \.enabled) ?? s.models.first
        return first?.model.isEmpty == false ? first!.model : (first?.name ?? "未配置")
    }

    private var mcpSummary: String {
        guard let s = store.settings else { return "查看" }
        if s.externalServers.isEmpty { return "未连接" }
        let enabledCount = s.externalServers.filter(\.enabled).count
        return "\(enabledCount) 个已连接"
    }

    private var browserSummary: String {
        guard store.isPaired else { return "需连接主机" }
        guard let browser = store.settings?.browser else { return "查看" }
        if browser.engine == "off" { return "已停用" }
        if browser.engine == "moli" { return browser.available ? "内置浏览器" : "内置浏览器不可用" }
        if browser.engine == "ego" { return browser.available ? "Ego Lite" : "Ego Lite 不可用" }
        if browser.supported == false { return "主机暂不支持" }
        return browser.available ? "浏览器已就绪" : "未检测到浏览器"
    }

    private var guardrailsSummary: String {
        let approval = store.settings?.approval ?? store.meta?.approval ?? "ask"
        return approval == "ask" ? "需审批" : "自动"
    }

    var body: some View {
        NavigationStack(path: $navPath) {
            List {
                Section {
                    NavigationLink(value: SettingsDestination.hostAndConnection) {
                        HStack(spacing: 12) {
                            SettingsRowIcon(symbol: "desktopcomputer", color: .blue)
                            Text("主机与连接")
                                .foregroundStyle(.primary)
                            Spacer()
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(connectionDotColor)
                                    .frame(width: 7, height: 7)
                                Text(currentConnectionSummary)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Section {
                    NavigationLink(value: SettingsDestination.models) {
                        HStack(spacing: 12) {
                            SettingsRowIcon(symbol: "cpu", color: .indigo)
                            Text("模型接口")
                                .foregroundStyle(.primary)
                            Spacer()
                            Text(defaultModelSummary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }

                    NavigationLink(value: SettingsDestination.connectors) {
                        HStack(spacing: 12) {
                            SettingsRowIcon(symbol: "powerplug.fill", color: .orange)
                            Text("连接器")
                                .foregroundStyle(.primary)
                            Spacer()
                            Text(mcpSummary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                Section {
                    NavigationLink(value: SettingsDestination.browser) {
                        HStack(spacing: 12) {
                            SettingsRowIcon(symbol: "globe", color: .blue)
                            Text("浏览器")
                            Spacer()
                            Text(browserSummary).foregroundStyle(.secondary)
                        }
                    }
                    NavigationLink(value: SettingsDestination.notifications) {
                        HStack(spacing: 12) {
                            SettingsRowIcon(symbol: "bell.badge.fill", color: .red)
                            Text("通知")
                            Spacer()
                            Text(TelosNotices.shared.permitted ? "已开启" : "未开启")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }

                    NavigationLink(value: SettingsDestination.appearance) {
                        HStack(spacing: 12) {
                            SettingsRowIcon(symbol: "textformat.size", color: .purple)
                            Text("外观")
                                .foregroundStyle(.primary)
                            Spacer()
                            Text("主聊字号 \(Int(chatSize))")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }

                    NavigationLink(value: SettingsDestination.guardrails) {
                        HStack(spacing: 12) {
                            SettingsRowIcon(symbol: "lock.shield.fill", color: .green)
                            Text("审批与安全")
                                .foregroundStyle(.primary)
                            Spacer()
                            Text(guardrailsSummary)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                } footer: {
                    HStack {
                        Spacer()
                        Text("Telos v\(store.settings?.version ?? store.meta?.version ?? "0.2.0")")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                            .padding(.top, 10)
                        Spacer()
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background { LiquidAmbientBackdrop() }
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.large)
            .navigationDestination(for: SettingsDestination.self) { dest in
                switch dest {
                case .hostAndConnection:
                    HostAndConnectionSubView(store: store)
                case .models:
                    ModelsSettingsSubView(store: store)
                case .connectors:
                    ConnectorsDirectorySubView(store: store)
                case .browser:
                    EgoBrowserSettings(store: store)
                case .notifications:
                    NoticeSettingsView(store: store)
                case .appearance:
                    AppearanceSettingsView(store: store)
                case .guardrails:
                    GuardrailsSettingsSubView(store: store)
                }
            }
            .refreshable {
                await store.refreshSettings()
                await store.refreshDevices()
                await store.syncLatestRoutesQuietly()
            }
            .task {
                await store.refreshSettings()
                await store.refreshDevices()
            }
        }
        .onChange(of: store.selectedTab) { _, nextTab in
            if nextTab != .settings && !navPath.isEmpty {
                navPath = NavigationPath()
            }
        }
    }
}

private struct AppearanceSettingsView: View {
    let store: TelosStore
    @AppStorage(MainChatAppearance.avatarKey) private var avatarDiameter = MainChatAppearance.defaultAvatar
    @AppStorage(MainChatAppearance.sizeKey) private var chatSize = MainChatAppearance.standard
    @ScaledMetric(relativeTo: .body) private var systemSize: CGFloat = 17

    var body: some View {
        Form {
            Section("主聊头像") {
                VStack(spacing: 12) {
                    VStack(spacing: 6) {
                        CompanionAvatarView(mood: .idle, customImage: store.customAvatarImage, size: avatarDiameter)
                            .accessibilityLabel("主聊头像预览")
                        CompanionNameLabel(name: store.assistantName, connected: store.wsConnected, avatarDiameter: avatarDiameter, baseFontSize: 12)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .companionNameGlass()
                    }
                    .frame(maxWidth: .infinity, minHeight: MainChatAppearance.avatarRange.upperBound + 56)
                    HStack {
                        Text("头像与名字大小")
                        Spacer()
                        Text("\(Int(avatarDiameter)) pt")
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    }
                    Slider(value: $avatarDiameter, in: MainChatAppearance.avatarRange, step: 2) {
                        Text("主聊头像大小")
                    } minimumValueLabel: {
                        Image(systemName: "circle.fill").font(.system(size: 10))
                    } maximumValueLabel: {
                        Image(systemName: "circle.fill").font(.system(size: 22))
                    }
                    .accessibilityValue("\(Int(avatarDiameter)) 磅")
                }
                .padding(.vertical, 6)
                Button("恢复默认头像大小") { avatarDiameter = MainChatAppearance.defaultAvatar }
                    .disabled(avatarDiameter == MainChatAppearance.defaultAvatar)
            }

            Section("主聊文字预览") {
                VStack(spacing: 12) {
                    Text("今天有什么安排？")
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    Text("上午开会，下午留点时间去散步。")
                        .padding(.horizontal, 14)
                        .padding(.vertical, 11)
                        .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.system(size: systemSize * chatSize / MainChatAppearance.standard))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 8)
            }

            Section {
                VStack(spacing: 12) {
                    HStack {
                        Text("主聊字号")
                        Spacer()
                        Text("\(Int(chatSize)) pt")
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    }
                    Slider(value: $chatSize, in: MainChatAppearance.range, step: 1) {
                        Text("主聊字号")
                    } minimumValueLabel: {
                        Image(systemName: "textformat.size.smaller")
                    } maximumValueLabel: {
                        Image(systemName: "textformat.size.larger")
                    }
                    .accessibilityValue("\(Int(chatSize)) 磅")
                }
                .padding(.vertical, 6)
                Button("恢复默认字号") { chatSize = MainChatAppearance.standard }
                    .disabled(chatSize == MainChatAppearance.standard)
            } footer: {
                Text("头像大小和字号仅对本机主聊生效，旁聊保持默认大小。")
            }
        }
        .scrollContentBackground(.hidden)
        .background { LiquidAmbientBackdrop() }
        .navigationTitle("外观")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct SettingsRowIcon: View {
    let symbol: String
    let color: Color

    var body: some View {
        RoundedRectangle(cornerRadius: 7, style: .continuous)
            .fill(color.gradient)
            .frame(width: 29, height: 29)
            .overlay {
                Image(systemName: symbol)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.white)
            }
    }
}

// MARK: - Unified Level 2 (1): 主机与连接 (整合：连接通道 + 隧道/中继配置 + 登录在这台主机的终端 + 配对/切换/断开)

private struct HostAndConnectionSubView: View {
    @Bindable var store: TelosStore
    @State private var showScanner: Bool = false
    @State private var showPairQRSheet: Bool = false
    @State private var manualAddress: String = ""
    @State private var connectError: String?
    @State private var isChannelListExpanded: Bool = false

    private var orderedRoutes: [TelosRoute] {
        store.savedRoutes.sorted { ($0.tierRank, $0.priority) < ($1.tierRank, $1.priority) }
    }

    private func routeDisplayTitle(_ route: TelosRoute) -> String {
        let host = URL(string: route.url)?.host?.lowercased() ?? ""
        if route.isLoopback { return "本机直连" }
        switch route.kind {
        case "lan":
            return host.hasSuffix(".local") ? "局域网 Bonjour (.local)" : "局域网直连 IP"
        case "tailscale":
            return host.hasSuffix(".ts.net") ? "Tailscale MagicDNS" : "Tailscale 直连 IP"
        case "public":
            return "公网隧道"
        case "relay":
            return "远程中继"
        default:
            return route.shortBadge
        }
    }

    private var remoteConfigBadge: String {
        guard let s = store.settings else { return "配置" }
        let hasPub = !s.publicUrl.trimmingCharacters(in: .whitespaces).isEmpty
        let hasRelay = s.relay.enabled
        if hasPub && hasRelay { return "隧道 + 中继热备" }
        if hasPub { return "已开启公网隧道" }
        if hasRelay { return "已开启远程中继" }
        return "仅局域网 / Tailscale"
    }

    var body: some View {
        List {
            if !store.isPaired {
                Section("当前运行模式") {
                    HStack(alignment: .top, spacing: 12) {
                        Circle()
                            .fill(Color.gray.opacity(0.75))
                            .frame(width: 10, height: 10)
                            .padding(.top, 5)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("仅在手机本机独立运行")
                                .font(.subheadline.weight(.semibold))
                            Text("当前无需安装电脑服务端，对话、个人记忆、事务、动态资源与云端连接器均在 iPhone 本地运行。随时连上电脑即可解锁电脑终端编译、桌面实时浏览器接管与 24 小时后台值守。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 2)
                }

                Section("连接主电脑（解锁电脑终端与桌面浏览器）") {
                    Button {
                        showScanner = true
                    } label: {
                        Label("扫描电脑端配对二维码（推荐）", systemImage: "qrcode.viewfinder")
                            .font(.body.weight(.semibold))
                    }
                    .disabled(store.isConnecting)

                    TextField("或输入电脑端地址，如 http://192.168.1.12:8787", text: $manualAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.footnote.monospaced())

                    if let connectError {
                        Text(connectError)
                            .font(.caption)
                            .foregroundStyle(.red)
                    }

                    Button {
                        Task {
                            connectError = await store.connectWithScanOrInput(manualAddress)
                        }
                    } label: {
                        HStack {
                            if store.isConnecting { ProgressView().padding(.trailing, 6) }
                            Text(store.isConnecting ? "正在连接电脑…" : "连接这台电脑")
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(store.isConnecting || manualAddress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                if !orderedRoutes.isEmpty {
                    Section("曾连接过的电脑通道（点按直连）") {
                        ForEach(orderedRoutes) { route in
                            Button {
                                Task {
                                    connectError = await store.connectWithScanOrInput(route.url)
                                }
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(route.shortBadge)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                        Text(route.url)
                                            .font(.caption2.monospaced())
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    Image(systemName: "bolt.horizontal.circle")
                                        .foregroundStyle(Color.accentColor)
                                }
                            }
                            .disabled(store.isConnecting)
                        }
                    }
                }
            } else {
                // 1. 可折叠连接通道选择器（默认仅展示当前连接方式，点击展开切换）+ 服务端通道配置
                Section {
                    Button {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            isChannelListExpanded.toggle()
                        }
                    } label: {
                        HStack(spacing: 8) {
                            Text("连接方式")
                                .foregroundStyle(.primary)
                            Spacer()
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(store.wsConnected ? Color.green : Color.orange)
                                    .frame(width: 7, height: 7)
                                Text(store.activeRoute.map { routeDisplayTitle($0) } ?? (store.wsConnected ? "已连接" : "重连中…"))
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Image(systemName: isChannelListExpanded ? "chevron.up" : "chevron.down")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if isChannelListExpanded {
                        ForEach(orderedRoutes) { route in
                            Button {
                                Task { await store.switchManually(to: route) }
                                withAnimation(.easeInOut(duration: 0.2)) {
                                    isChannelListExpanded = false
                                }
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(routeDisplayTitle(route))
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                        Text(route.url)
                                            .font(.caption2.monospaced())
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                    Spacer()
                                    if route.url == store.activeOrigin {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(.green)
                                    }
                                }
                                .padding(.leading, 8)
                            }
                        }

                        Button {
                            Task { await store.reprobeAndSwitchIfBetter(forceReconnect: true) }
                            withAnimation(.easeInOut(duration: 0.2)) {
                                isChannelListExpanded = false
                            }
                        } label: {
                            Label("自动优选最快通道", systemImage: "wand.and.stars")
                                .font(.subheadline.weight(.medium))
                                .padding(.leading, 8)
                        }
                    }

                    NavigationLink {
                        RemoteRouteConfigSubView(store: store)
                    } label: {
                        HStack {
                            Text("配置公网隧道与中继服务器")
                            Spacer()
                            Text(remoteConfigBadge)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                } header: {
                    Text("连接通道")
                }

                // 3. 当前登录在这台主电脑上的客户端（你的手机、电脑桌面端）
                Section {
                    ForEach(store.connectedDevices) { dev in
                        let live = dev.isCurrent ? store.wsConnected : dev.wsCount > 0
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(dev.name)
                                        .font(.subheadline.weight(.medium))
                                    if dev.isCurrent {
                                        Text("本机")
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(Color.accentColor)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 1.5)
                                            .background(Color.accentColor.opacity(0.14), in: Capsule())
                                    }
                                }
                                Text("\(dev.ip) · \(live ? "在线" : "最近活跃")")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Circle()
                                .fill(live ? Color.green : Color.secondary.opacity(0.35))
                                .frame(width: 8, height: 8)
                        }
                        .swipeActions(edge: .trailing) {
                            if !dev.isCurrent {
                                Button(role: .destructive) {
                                    Task { await store.kickDevice(dev.id) }
                                } label: {
                                    Label("移除", systemImage: "person.slash.fill")
                                }
                            }
                        }
                    }

                    Button {
                        showPairQRSheet = true
                    } label: {
                        Label("生成配对二维码（让其他手机或平板连入）", systemImage: "qrcode")
                    }
                } header: {
                    Text("登录在这台主电脑上的终端 (\(max(1, store.connectedDevices.count)))")
                } footer: {
                    Text("向其他终端提供扫码配对，或左滑移除不再使用的手机客户端。")
                }

                // 3. 换一台主电脑或退回纯手机模式
                Section {
                    Button {
                        showScanner = true
                    } label: {
                        Label("扫码切换到另一台主电脑", systemImage: "qrcode.viewfinder")
                    }

                    Button(role: .destructive) {
                        store.disconnectHost()
                    } label: {
                        Label("断开电脑，切回仅手机本机运行", systemImage: "iphone")
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background { LiquidAmbientBackdrop() }
        .navigationTitle("主机与连接")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await store.refreshSettings()
            await store.refreshDevices()
            await store.syncLatestRoutesQuietly()
        }
        .task {
            await store.refreshDevices()
        }
        .sheet(isPresented: $showPairQRSheet) {
            GeneratePairQRSheet(store: store)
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
    }
}

// MARK: - Level 3: 公网隧道与远程中继服务端参数页

private struct RemoteRouteConfigSubView: View {
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var lanEnabled: Bool = true
    @State private var publicUrl: String = ""
    @State private var relayEnabled: Bool = false
    @State private var relayServerUrl: String = ""
    @State private var relayAuthToken: String = ""
    @State private var didHydrate: Bool = false
    @State private var saving: Bool = false

    var body: some View {
        Form {
            Section("局域网与 Tailscale") {
                Toggle("允许局域网与 Tailscale 直连", isOn: $lanEnabled)
            }

            Section {
                TextField("https://telos-home.example.com", text: $publicUrl)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .font(.footnote.monospaced())
            } header: {
                Text("公网 HTTPS 隧道（出门在外优先）")
            } footer: {
                Text("填写绑定到主电脑的 Cloudflare Named Tunnel 或 HTTPS 反向代理域名。")
            }

            Section {
                Toggle("启用 Telos Relay 远程中继（互为备份）", isOn: $relayEnabled)
                TextField("https://relay.example.com", text: $relayServerUrl)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .font(.footnote.monospaced())
                SecureField("私有中继口令（可选，留空不改）", text: $relayAuthToken)

                if let pubRelay = store.settings?.relay.publicRelayUrl, !pubRelay.isEmpty {
                    LabeledContent("已分配子域名") {
                        Text(pubRelay)
                            .font(.caption2.monospaced())
                            .lineLimit(1)
                    }
                }
            } header: {
                Text("远程中继服务器（备用兜底）")
            } footer: {
                Text("与公网隧道同时开启时互为热备：隧道不可达时自动无感切换至中继。")
            }
        }
        .navigationTitle("隧道与中继配置")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(saving ? "保存中…" : "保存") {
                    Task { await save() }
                }
                .disabled(saving)
            }
        }
        .onAppear {
            guard !didHydrate, let s = store.settings else { return }
            lanEnabled = s.lanEnabled
            publicUrl = s.publicUrl
            relayEnabled = s.relay.enabled
            relayServerUrl = s.relay.relayServerUrl
            didHydrate = true
        }
    }

    private func save() async {
        saving = true
        var patch = SettingsPatch(
            lanEnabled: lanEnabled,
            publicUrl: publicUrl.trimmingCharacters(in: .whitespacesAndNewlines),
            relayEnabled: relayEnabled,
            relayServerUrl: relayServerUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        let token = relayAuthToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if !token.isEmpty {
            patch.relayAuthToken = token
        }
        let ok = await store.applySettingsPatch(patch)
        await store.syncLatestRoutesQuietly()
        saving = false
        if ok {
            store.showToast(level: "info", text: "已更新通道配置")
            dismiss()
        }
    }
}

// MARK: - Level 2 (2): 模型接口子页面

private struct ModelsSettingsSubView: View {
    @Bindable var store: TelosStore
    @State private var editingModel: ModelEditorTarget?

    struct ModelEditorTarget: Identifiable {
        let id: String
        let existing: ModelEndpointView?
    }

    var body: some View {
        List {
            if let s = store.settings, !s.models.isEmpty {
                let enabledModels = s.models.filter(\.enabled)
                let selectedDefaultId = s.defaultModelId ?? enabledModels.first?.id ?? s.models.first?.id ?? ""
                let selectedDefaultModel = enabledModels.first(where: { $0.id == selectedDefaultId })
                    ?? s.models.first(where: { $0.id == selectedDefaultId })

                Section("主力默认模型") {
                    NavigationLink {
                        DefaultModelPickerView(
                            models: enabledModels,
                            selectedEndpointId: selectedDefaultId,
                            selectedModelName: selectedDefaultModel?.model ?? "",
                            store: store
                        )
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text("当前使用模型")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                if let current = selectedDefaultModel {
                                    Text(current.protocolType.uppercased())
                                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1.5)
                                        .background(Color.secondary.opacity(0.14), in: Capsule())
                                }
                            }
                            if let current = selectedDefaultModel {
                                Text(current.model)
                                    .font(.subheadline.monospaced().weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                if current.name != current.model && !current.name.isEmpty {
                                    Text(current.name)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                }
                            } else {
                                Text("请选择默认模型")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }

                Section("已配置接口 (\(s.models.count))") {
                    ForEach(s.models) { item in
                        Button {
                            editingModel = ModelEditorTarget(id: item.id, existing: item)
                        } label: {
                            HStack(spacing: 8) {
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(item.name)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                            .truncationMode(.tail)
                                        Text(item.protocolType.uppercased())
                                            .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                            .padding(.horizontal, 5)
                                            .padding(.vertical, 2)
                                            .background(Color.secondary.opacity(0.15), in: Capsule())
                                            .fixedSize()
                                    }
                                    Text(item.model)
                                        .font(.caption.monospaced())
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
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
            }

            Section {
                Button {
                    editingModel = ModelEditorTarget(id: "new", existing: nil)
                } label: {
                    Label("添加模型接口（OpenAI / Anthropic 兼容）", systemImage: "plus.circle")
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background { LiquidAmbientBackdrop() }
        .navigationTitle("模型接口")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editingModel) { target in
            ModelEndpointEditorSheet(existing: target.existing, store: store)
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
}

// MARK: - Level 2 (3): 连接器目录与管理页 (对齐 IMG_9324.png：搜索框 + 右侧加号 + 可连接/已连接 + 精选与常用连接器)

private struct ConnectorPresetSpec: Identifiable {
    let id: String
    let name: String
    let subtitle: String
    let category: Category
    let endpointHost: String
    let endpointPath: String
    let requiresToken: Bool
    let tokenHint: String
    let badgeText: String?
    let symbolName: String?
    let gradient: [Color]
    let needsApprovalByDefault: Bool

    var defaultURL: String { "https://" + endpointHost + endpointPath }

    enum Category: String {
        case featured
        case productivity
        case developer
    }
}

private enum ConnectorCatalog {
    static let all: [ConnectorPresetSpec] = [
        // 1. 精选 (Featured — 大图标卡片)
        ConnectorPresetSpec(
            id: "preset-deepwiki",
            name: "DeepWiki",
            subtitle: "免密钥直连任意 GitHub 开源项目架构维基、源码脉络与深度技术问答",
            category: .featured,
            endpointHost: "mcp.deepwiki.com",
            endpointPath: "/mcp",
            requiresToken: false,
            tokenHint: "公开免密钥服务，点击下方连接即可立即启用",
            badgeText: nil,
            symbolName: "book.closed.fill",
            gradient: [Color(red: 0.16, green: 0.52, blue: 0.96), Color(red: 0.09, green: 0.28, blue: 0.72)],
            needsApprovalByDefault: false
        ),
        ConnectorPresetSpec(
            id: "preset-github",
            name: "GitHub",
            subtitle: "查看与管理代码仓库、Issue 跟进、Pull Request 审查及 Actions 工作流状态",
            category: .featured,
            endpointHost: "api.githubcopilot.com",
            endpointPath: "/mcp/",
            requiresToken: true,
            tokenHint: "填入 GitHub Personal Access Token",
            badgeText: nil,
            symbolName: "chevron.left.forwardslash.chevron.right",
            gradient: [Color(red: 0.18, green: 0.20, blue: 0.25), Color(red: 0.08, green: 0.09, blue: 0.12)],
            needsApprovalByDefault: true
        ),
        ConnectorPresetSpec(
            id: "preset-context7",
            name: "Context7 实时文档",
            subtitle: "免密钥拉取最新框架与 SDK 官方文档（SwiftUI、React、Node、Python 等），告别过期代码",
            category: .featured,
            endpointHost: "mcp.context7.com",
            endpointPath: "/mcp",
            requiresToken: false,
            tokenHint: "免密钥即可直接连接（可选填 API Key 提升配额）",
            badgeText: "C7",
            symbolName: nil,
            gradient: [Color(red: 0.08, green: 0.68, blue: 0.46), Color(red: 0.04, green: 0.44, blue: 0.32)],
            needsApprovalByDefault: false
        ),

        // 2. 效率提升 (Productivity & Search)
        ConnectorPresetSpec(
            id: "preset-notion",
            name: "Notion",
            subtitle: "检索、阅读与整理你的 Notion 页面、个人知识库与数据库记录",
            category: .productivity,
            endpointHost: "mcp.notion.com",
            endpointPath: "/mcp",
            requiresToken: true,
            tokenHint: "填入 Notion Internal Integration Secret",
            badgeText: "N",
            symbolName: nil,
            gradient: [Color(red: 0.22, green: 0.22, blue: 0.24), Color(red: 0.10, green: 0.10, blue: 0.12)],
            needsApprovalByDefault: true
        ),
        ConnectorPresetSpec(
            id: "preset-exa",
            name: "Exa 联网深搜",
            subtitle: "高质量全网语义搜索、网页正文提取、论文与最新行业动态检索",
            category: .productivity,
            endpointHost: "mcp.exa.ai",
            endpointPath: "/mcp",
            requiresToken: true,
            tokenHint: "填入 Exa API Key",
            badgeText: nil,
            symbolName: "globe.americas.fill",
            gradient: [Color(red: 0.24, green: 0.36, blue: 0.94), Color(red: 0.42, green: 0.18, blue: 0.84)],
            needsApprovalByDefault: false
        ),
        ConnectorPresetSpec(
            id: "preset-linear",
            name: "Linear",
            subtitle: "查询与更新团队研发任务、项目里程碑、周期看板与缺陷单",
            category: .productivity,
            endpointHost: "mcp.linear.app",
            endpointPath: "/mcp",
            requiresToken: true,
            tokenHint: "填入 Linear Personal API Key",
            badgeText: nil,
            symbolName: "line.diagonal.arrow",
            gradient: [Color(red: 0.36, green: 0.38, blue: 0.92), Color(red: 0.22, green: 0.23, blue: 0.66)],
            needsApprovalByDefault: true
        ),
        ConnectorPresetSpec(
            id: "preset-figma",
            name: "Figma",
            subtitle: "读取设计稿图层结构、组件规范与视觉变量，辅助还原界面代码",
            category: .productivity,
            endpointHost: "mcp.figma.com",
            endpointPath: "/mcp",
            requiresToken: true,
            tokenHint: "填入 Figma Personal Access Token",
            badgeText: "F",
            symbolName: nil,
            gradient: [Color(red: 0.95, green: 0.31, blue: 0.18), Color(red: 0.64, green: 0.22, blue: 0.88)],
            needsApprovalByDefault: false
        ),

        // 3. 开发与云服务 (Developer & AI Infrastructure)
        ConnectorPresetSpec(
            id: "preset-huggingface",
            name: "Hugging Face",
            subtitle: "检索开源大模型、数据集、Spaces 应用与最新 AI 论文前沿动态",
            category: .developer,
            endpointHost: "huggingface.co",
            endpointPath: "/mcp",
            requiresToken: false,
            tokenHint: "支持免密钥检索公开模型与论文（也可填入 HF Token 访问私有库）",
            badgeText: "HF",
            symbolName: nil,
            gradient: [Color(red: 0.98, green: 0.72, blue: 0.12), Color(red: 0.92, green: 0.48, blue: 0.08)],
            needsApprovalByDefault: false
        ),
        ConnectorPresetSpec(
            id: "preset-cloudflare",
            name: "Cloudflare",
            subtitle: "查看与管理域名 DNS、Workers 服务、KV 存储及网络状态",
            category: .developer,
            endpointHost: "bindings.mcp.cloudflare.com",
            endpointPath: "/mcp",
            requiresToken: true,
            tokenHint: "填入 Cloudflare API Token",
            badgeText: nil,
            symbolName: "cloud.fill",
            gradient: [Color(red: 0.96, green: 0.51, blue: 0.12), Color(red: 0.88, green: 0.33, blue: 0.06)],
            needsApprovalByDefault: true
        ),
        ConnectorPresetSpec(
            id: "preset-supabase",
            name: "Supabase",
            subtitle: "查询 Postgres 表结构、执行数据分析与管理后端项目状态",
            category: .developer,
            endpointHost: "mcp.supabase.com",
            endpointPath: "/mcp",
            requiresToken: true,
            tokenHint: "填入 Supabase Personal Access Token",
            badgeText: nil,
            symbolName: "bolt.fill",
            gradient: [Color(red: 0.16, green: 0.78, blue: 0.52), Color(red: 0.07, green: 0.48, blue: 0.32)],
            needsApprovalByDefault: true
        ),
        ConnectorPresetSpec(
            id: "preset-sentry",
            name: "Sentry",
            subtitle: "追踪线上应用崩溃堆栈、高频异常告警与版本稳定性指标",
            category: .developer,
            endpointHost: "mcp.sentry.dev",
            endpointPath: "/mcp",
            requiresToken: true,
            tokenHint: "填入 Sentry User Auth Token",
            badgeText: nil,
            symbolName: "waveform.path.ecg",
            gradient: [Color(red: 0.45, green: 0.26, blue: 0.78), Color(red: 0.24, green: 0.14, blue: 0.46)],
            needsApprovalByDefault: false
        ),
    ]
}

private struct ConnectorsDirectorySubView: View {
    @Bindable var store: TelosStore
    @Namespace private var tabNS

    @State private var searchText: String = ""
    @State private var filterTab: FilterTab = .available
    @State private var selectedPreset: ConnectorPresetSpec?
    @State private var editingExternal: ExternalEditorTarget?

    enum FilterTab: String, CaseIterable, Identifiable {
        case available = "可连接"
        case connected = "已连接"
        var id: String { rawValue }
    }

    struct ExternalEditorTarget: Identifiable {
        let id: String
        let existing: ExternalServerView?
    }

    private func matchedConnectedServer(for preset: ConnectorPresetSpec) -> ExternalServerView? {
        guard let servers = store.settings?.externalServers else { return nil }
        let cleanPresetURL = preset.defaultURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        return servers.first { srv in
            if srv.id == preset.id { return true }
            let cleanSrvURL = srv.url.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
            if cleanSrvURL == cleanPresetURL { return true }
            return srv.name.caseInsensitiveCompare(preset.name) == .orderedSame
        }
    }

    private func presetMatching(server: ExternalServerView) -> ConnectorPresetSpec? {
        let cleanSrvURL = server.url.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        return ConnectorCatalog.all.first { p in
            p.id == server.id
                || p.defaultURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased() == cleanSrvURL
                || p.name.caseInsensitiveCompare(server.name) == .orderedSame
        }
    }

    private var filteredCatalog: [ConnectorPresetSpec] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return ConnectorCatalog.all }
        return ConnectorCatalog.all.filter {
            $0.name.lowercased().contains(q) || $0.subtitle.lowercased().contains(q)
        }
    }

    private var filteredConnectedServers: [ExternalServerView] {
        let list = store.settings?.externalServers ?? []
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return list }
        return list.filter {
            $0.name.lowercased().contains(q)
                || $0.description.lowercased().contains(q)
                || $0.url.lowercased().contains(q)
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                // Top Row: [🔍 搜索连接器] + Right [+] Manual Custom MCP Button
                TelosGlassCluster(spacing: 10) {
                    HStack(spacing: 10) {
                        HStack(spacing: 8) {
                            Image(systemName: "magnifyingglass")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                            TextField("搜索连接器", text: $searchText)
                                .font(.body)
                            if !searchText.isEmpty {
                                Button {
                                    searchText = ""
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal, 14)
                        .frame(height: 44)
                        .telosGlassCapsule(interactive: true)

                        Button {
                            editingExternal = ExternalEditorTarget(id: "new-custom-mcp", existing: nil)
                        } label: {
                            Image(systemName: "plus")
                                .font(.system(size: 18, weight: .semibold))
                                .foregroundStyle(.primary)
                                .frame(width: 44, height: 44)
                                .telosGlassCapsule(interactive: true)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("手动添加自定义连接器")
                    }
                }

                // Segmented Capsule Switcher: 可连接 | 已连接
                HStack(spacing: 4) {
                    ForEach(FilterTab.allCases) { tab in
                        let isSelected = filterTab == tab
                        Button {
                            UISelectionFeedbackGenerator().selectionChanged()
                            withAnimation(.spring(response: 0.26, dampingFraction: 0.84)) {
                                filterTab = tab
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Text(tab.rawValue)
                                    .font(.subheadline.weight(isSelected ? .semibold : .medium))
                                if tab == .connected, let count = store.settings?.externalServers.count, count > 0 {
                                    Text("\(count)")
                                        .font(.caption2.monospaced().weight(.bold))
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1)
                                        .background(Color.primary.opacity(0.12), in: Capsule())
                                }
                            }
                            .foregroundStyle(isSelected ? .primary : .secondary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 38)
                            .background {
                                if isSelected {
                                    Capsule()
                                        .fill(Color.primary.opacity(0.14))
                                        .matchedGeometryEffect(id: "connector-filter-pill", in: tabNS)
                                }
                            }
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(4)
                .telosGlassCapsule()

                if filterTab == .available {
                    availableCatalogContent
                } else {
                    connectedListContent
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 32)
        }
        .scrollDismissesKeyboard(.interactively)
        .background { LiquidAmbientBackdrop() }
        .navigationTitle("连接器")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $selectedPreset) { preset in
            ConnectorQuickConnectSheet(preset: preset, store: store)
        }
        .sheet(item: $editingExternal) { target in
            McpServerEditorSheet(
                existing: target.existing,
                store: store,
                onDelete: { id in
                    deleteExternalServer(id)
                }
            )
        }
    }

    // MARK: - 可连接 (精选大卡片 + 效率提升 + 开发与云服务，1:1 对齐 IMG_9324.png)

    @ViewBuilder
    private var availableCatalogContent: some View {
        let featured = filteredCatalog.filter { $0.category == .featured }
        let productivity = filteredCatalog.filter { $0.category == .productivity }
        let developer = filteredCatalog.filter { $0.category == .developer }

        if featured.isEmpty && productivity.isEmpty && developer.isEmpty {
            VStack(spacing: 12) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 28, weight: .light))
                    .foregroundStyle(.secondary)
                Text("未找到匹配的内置连接器")
                    .font(.subheadline.weight(.semibold))
                Text("你可以点击搜索框右侧的 + 按钮，手动输入任意连接器地址接入")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 36)
            .telosGlassCard(cornerRadius: 22)
        } else {
            if !featured.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text("精选")
                        .font(.headline.weight(.bold))
                        .padding(.horizontal, 4)

                    VStack(spacing: 0) {
                        ForEach(Array(featured.enumerated()), id: \.element.id) { index, item in
                            let existing = matchedConnectedServer(for: item)
                            Button {
                                if let existing {
                                    editingExternal = ExternalEditorTarget(id: existing.id, existing: existing)
                                } else {
                                    selectedPreset = item
                                }
                            } label: {
                                HStack(alignment: .center, spacing: 14) {
                                    VStack(alignment: .leading, spacing: 6) {
                                        HStack(spacing: 6) {
                                            Text(item.name)
                                                .font(.body.weight(.semibold))
                                                .foregroundStyle(.primary)

                                            if existing != nil {
                                                Text("已连接")
                                                    .font(.caption2.weight(.semibold))
                                                    .foregroundStyle(.green)
                                                    .padding(.horizontal, 6)
                                                    .padding(.vertical, 2)
                                                    .background(Color.green.opacity(0.15), in: Capsule())
                                            } else if !item.requiresToken {
                                                Text("免密钥")
                                                    .font(.caption2.weight(.semibold))
                                                    .foregroundStyle(.cyan)
                                                    .padding(.horizontal, 6)
                                                    .padding(.vertical, 2)
                                                    .background(Color.cyan.opacity(0.15), in: Capsule())
                                            }
                                        }

                                        Text(item.subtitle)
                                            .font(.footnote)
                                            .foregroundStyle(.secondary)
                                            .multilineTextAlignment(.leading)
                                            .lineLimit(3)
                                    }

                                    Spacer(minLength: 4)

                                    ConnectorBrandSquircleIcon(spec: item, size: 60, cornerRadius: 16)
                                }
                                .padding(.horizontal, 16)
                                .padding(.vertical, 16)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)

                            if index < featured.count - 1 {
                                Divider()
                                    .padding(.horizontal, 16)
                            }
                        }
                    }
                    .telosGlassCard(cornerRadius: 22)
                }
            }

            if !productivity.isEmpty {
                compactConnectorSection(title: "效率提升", items: productivity)
            }

            if !developer.isEmpty {
                compactConnectorSection(title: "开发与云服务", items: developer)
            }
        }
    }

    @ViewBuilder
    private func compactConnectorSection(title: String, items: [ConnectorPresetSpec]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.headline.weight(.bold))
                .padding(.horizontal, 4)
                .padding(.top, 4)

            VStack(spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    let existing = matchedConnectedServer(for: item)
                    Button {
                        if let existing {
                            editingExternal = ExternalEditorTarget(id: existing.id, existing: existing)
                        } else {
                            selectedPreset = item
                        }
                    } label: {
                        HStack(spacing: 14) {
                            ConnectorBrandSquircleIcon(spec: item, size: 38, cornerRadius: 10)

                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.name)
                                    .font(.body.weight(.medium))
                                    .foregroundStyle(.primary)
                                Text(item.subtitle)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }

                            Spacer(minLength: 8)

                            Text(existing != nil ? "查看" : "连接")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 13)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if index < items.count - 1 {
                        Divider()
                            .padding(.leading, 68)
                    }
                }
            }
            .telosGlassCard(cornerRadius: 22)
        }
    }

    // MARK: - 已连接 (Connected Catalog + Custom MCP Servers)

    @ViewBuilder
    private var connectedListContent: some View {
        let connected = filteredConnectedServers
        if connected.isEmpty {
            VStack(spacing: 12) {
                Image(systemName: "powerplug")
                    .font(.system(size: 30, weight: .light))
                    .foregroundStyle(.secondary)
                Text(searchText.isEmpty ? "尚未连接任何连接器" : "没有匹配的已连接项")
                    .font(.subheadline.weight(.semibold))
                Text("在「可连接」中一键启用常用连接器，或点搜索框右侧 + 手动添加")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 38)
            .telosGlassCard(cornerRadius: 22)
        } else {
            VStack(spacing: 0) {
                ForEach(Array(connected.enumerated()), id: \.element.id) { index, srv in
                    let matchedPreset = presetMatching(server: srv)
                    Button {
                        editingExternal = ExternalEditorTarget(id: srv.id, existing: srv)
                    } label: {
                        HStack(spacing: 14) {
                            if let matchedPreset {
                                ConnectorBrandSquircleIcon(spec: matchedPreset, size: 40, cornerRadius: 10)
                            } else {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .fill(
                                        LinearGradient(
                                            colors: [Color.orange, Color.pink],
                                            startPoint: .topLeading,
                                            endPoint: .bottomTrailing
                                        )
                                    )
                                    .frame(width: 40, height: 40)
                                    .overlay {
                                        Image(systemName: srv.kind == "device" ? "desktopcomputer" : "powerplug.fill")
                                            .font(.system(size: 17, weight: .semibold))
                                            .foregroundStyle(.white)
                                    }
                            }

                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(srv.name)
                                        .font(.body.weight(.medium))
                                        .foregroundStyle(.primary)
                                    Circle()
                                        .fill(srv.enabled ? Color.green : Color.secondary.opacity(0.4))
                                        .frame(width: 7, height: 7)
                                }
                                Text(srv.tools.isEmpty ? srv.url : "已同步 \(srv.tools.count) 个工具 · \(srv.url)")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }

                            Spacer(minLength: 8)

                            Text("查看")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if index < connected.count - 1 {
                        Divider()
                            .padding(.leading, 70)
                    }
                }
            }
            .telosGlassCard(cornerRadius: 22)
        }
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

private struct ConnectorBrandSquircleIcon: View {
    let spec: ConnectorPresetSpec
    let size: CGFloat
    let cornerRadius: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            .fill(
                LinearGradient(
                    colors: spec.gradient,
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            )
            .frame(width: size, height: size)
            .overlay {
                if let badge = spec.badgeText {
                    Text(badge)
                        .font(.system(size: size * 0.38, weight: .heavy, design: .rounded))
                        .foregroundStyle(.white)
                } else if let symbol = spec.symbolName {
                    Image(systemName: symbol)
                        .font(.system(size: size * 0.42, weight: .semibold))
                        .foregroundStyle(.white)
                }
            }
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.18), lineWidth: 0.8)
            )
    }
}

// MARK: - Preset Connector One-Tap / Token Connect Sheet

private struct ConnectorQuickConnectSheet: View {
    let preset: ConnectorPresetSpec
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss

    @State private var endpointURL: String = ""
    @State private var bearerToken: String = ""
    @State private var needsApproval: Bool = true
    @State private var connecting: Bool = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 14) {
                        ConnectorBrandSquircleIcon(spec: preset, size: 54, cornerRadius: 14)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(preset.name)
                                .font(.headline.weight(.bold))
                            Text(preset.subtitle)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section {
                    if preset.requiresToken {
                        SecureField("输入访问令牌 (Bearer Token / API Key)", text: $bearerToken)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } else {
                        SecureField("访问令牌（可选，免密钥可直接留空）", text: $bearerToken)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }

                    TextField("服务地址", text: $endpointURL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)

                    Toggle("助手调用前需我批准", isOn: $needsApproval)
                } header: {
                    Text("连接配置")
                } footer: {
                    Text(preset.tokenHint)
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                }

                Section {
                    Button {
                        Task { await connectNow() }
                    } label: {
                        HStack {
                            Spacer()
                            if connecting {
                                ProgressView()
                                    .padding(.trailing, 6)
                            }
                            Text(connecting ? "正在连接并同步工具…" : "连接 \(preset.name)")
                                .font(.body.weight(.semibold))
                            Spacer()
                        }
                    }
                    .disabled(connecting || (preset.requiresToken && bearerToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                }
            }
            .navigationTitle("连接 \(preset.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
            }
            .onAppear {
                endpointURL = preset.defaultURL
                needsApproval = preset.needsApprovalByDefault
            }
        }
    }

    private func connectNow() async {
        guard let s = store.settings else { return }
        connecting = true
        errorMessage = nil

        let cleanURL = endpointURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanToken = bearerToken.trimmingCharacters(in: .whitespacesAndNewlines)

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

        let newEntry = ExternalServerInput(
            id: preset.id,
            kind: "mcp",
            name: preset.name,
            description: preset.subtitle,
            url: cleanURL,
            bearerToken: cleanToken.isEmpty ? nil : cleanToken,
            costTier: "low",
            needsApproval: needsApproval,
            enabled: true
        )

        if let idx = list.firstIndex(where: { $0.id == preset.id || $0.url == cleanURL }) {
            list[idx] = newEntry
        } else {
            list.append(newEntry)
        }

        let saved = await store.applySettingsPatch(SettingsPatch(externalServers: list))
        guard saved else {
            connecting = false
            errorMessage = "保存连接器配置失败，请重试"
            return
        }

        let probeRes = await store.probeExternalConnector(
            serverId: preset.id,
            url: cleanURL,
            bearerToken: cleanToken.isEmpty ? nil : cleanToken
        )
        await store.refreshSettings()
        if probeRes.ok {
            store.showToast(level: "info", text: "已连接 \(preset.name)（\(probeRes.tools.count) 个工具）")
            connecting = false
            dismiss()
            return
        } else {
            errorMessage = "已保存，但工具探测未通过：\(probeRes.error ?? "请检查网络或令牌")"
            connecting = false
        }
    }
}

// MARK: - Level 2 (4): 审批与安全子页面

private struct GuardrailsSettingsSubView: View {
    @Bindable var store: TelosStore
    @State private var showPasscodeConfigSheet: Bool = false

    var body: some View {
        List {
            Section("操作审批与访问保护") {
                Picker(
                    "敏感操作审批策略",
                    selection: Binding(
                        get: { store.settings?.approval ?? store.meta?.approval ?? "ask" },
                        set: { next in
                            Task { _ = await store.applySettingsPatch(SettingsPatch(approval: next)) }
                        }
                    )
                ) {
                    Text("写操作与执行命令前需批准").tag("ask")
                    Text("全部自动放行").tag("auto")
                }

                if store.isPaired {
                    Button {
                        showPasscodeConfigSheet = true
                    } label: {
                        HStack {
                            Text("远程访问口令保护")
                                .foregroundStyle(.primary)
                            Spacer()
                            Text(store.settings?.accessTokenEnabled == true ? "已启用" : "未设置")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                            Image(systemName: "chevron.right")
                                .font(.caption)
                                .foregroundStyle(.tertiary)
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background { LiquidAmbientBackdrop() }
        .navigationTitle("审批与安全")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showPasscodeConfigSheet) {
            PasscodeSettingsSheet(store: store)
        }
    }
}

// MARK: - Full-Width Model Selection Lists (Replaces Narrow Menu Popups)

private struct DefaultModelPickerView: View {
    let models: [ModelEndpointView]
    let selectedEndpointId: String
    let selectedModelName: String
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss
    @State private var searchText: String = ""
    @State private var isRefreshing: Bool = false

    private struct SelectableModelChoice: Identifiable {
        var id: String { "\(endpoint.id)::\(modelId)" }
        let endpoint: ModelEndpointView
        let modelId: String
        let label: String
    }

    private var groupedChoices: [(endpoint: ModelEndpointView, choices: [SelectableModelChoice])] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return models.compactMap { ep in
            var rawChoices: [SelectableModelChoice] = []
            var seen = Set<String>()
            if !ep.model.isEmpty {
                seen.insert(ep.model)
                rawChoices.append(SelectableModelChoice(endpoint: ep, modelId: ep.model, label: ep.model))
            }
            for opt in ep.availableModels where !seen.contains(opt.id) {
                seen.insert(opt.id)
                rawChoices.append(SelectableModelChoice(endpoint: ep, modelId: opt.id, label: opt.label))
            }
            let filtered = q.isEmpty
                ? rawChoices
                : rawChoices.filter {
                    $0.modelId.lowercased().contains(q)
                        || $0.label.lowercased().contains(q)
                        || ep.name.lowercased().contains(q)
                        || ep.protocolType.lowercased().contains(q)
                }
            return filtered.isEmpty ? nil : (ep, filtered)
        }
    }

    var body: some View {
        List {
            ForEach(groupedChoices, id: \.endpoint.id) { group in
                Section("\(group.endpoint.name) · \(group.endpoint.protocolType.uppercased())") {
                    ForEach(group.choices) { choice in
                        let isCurrent = choice.endpoint.id == selectedEndpointId && choice.modelId == selectedModelName
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            Task {
                                await switchDefaultModel(endpoint: choice.endpoint, targetModelId: choice.modelId)
                            }
                        } label: {
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 3) {
                                    if !choice.label.isEmpty && choice.label != choice.modelId {
                                        Text(choice.label)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                        Text(choice.modelId)
                                            .font(.caption.monospaced())
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    } else {
                                        Text(choice.modelId)
                                            .font(.footnote.monospaced().weight(isCurrent ? .semibold : .regular))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                            .minimumScaleFactor(0.85)
                                            .truncationMode(.middle)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)

                                if isCurrent {
                                    Image(systemName: "checkmark")
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(Color.accentColor)
                                }
                            }
                            .padding(.vertical, 2)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background { LiquidAmbientBackdrop() }
        .searchable(text: $searchText, prompt: "搜索模型名称或 ID")
        .navigationTitle("选择模型")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    Task { await refreshAllEndpointModels() }
                } label: {
                    if isRefreshing {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "arrow.clockwise")
                    }
                }
                .disabled(isRefreshing)
                .accessibilityLabel("刷新可用模型列表")
            }
        }
        .task {
            if models.allSatisfy({ $0.availableModels.isEmpty }) {
                await refreshAllEndpointModels()
            }
        }
    }

    private func switchDefaultModel(endpoint: ModelEndpointView, targetModelId: String) async {
        guard let s = store.settings else {
            dismiss()
            return
        }
        let updatedInputs: [ModelEndpointInput] = s.models.map { item in
            let isTarget = item.id == endpoint.id
            let nextModel = isTarget ? targetModelId : item.model
            let nextName = (isTarget && item.name == item.model) ? targetModelId : item.name
            return ModelEndpointInput(
                id: item.id,
                name: nextName,
                protocolType: item.protocolType,
                baseUrl: item.baseUrl,
                apiKey: nil,
                model: nextModel,
                tier: item.tier,
                enabled: item.enabled,
                availableModels: item.availableModels
            )
        }
        let ok = await store.applySettingsPatch(
            SettingsPatch(models: updatedInputs, defaultModelId: endpoint.id)
        )
        if ok {
            store.showToast(level: "info", text: "已切换模型：\(targetModelId)")
            dismiss()
        }
    }

    private func refreshAllEndpointModels() async {
        guard let s = store.settings, !s.models.isEmpty else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        var changed = false
        var updatedInputs: [ModelEndpointInput] = []
        for ep in s.models {
            let res = await store.discoverModelOptions(
                protocolType: ep.protocolType,
                baseUrl: ep.baseUrl,
                apiKey: nil,
                endpointId: ep.id
            )
            let nextAvail = res.ok && !res.models.isEmpty ? res.models : ep.availableModels
            if nextAvail != ep.availableModels { changed = true }
            updatedInputs.append(
                ModelEndpointInput(
                    id: ep.id,
                    name: ep.name,
                    protocolType: ep.protocolType,
                    baseUrl: ep.baseUrl,
                    apiKey: nil,
                    model: ep.model,
                    tier: ep.tier,
                    enabled: ep.enabled,
                    availableModels: nextAvail
                )
            )
        }
        if changed {
            _ = await store.applySettingsPatch(SettingsPatch(models: updatedInputs))
        }
    }
}

private struct DiscoveredModelPickerView: View {
    let options: [DiscoveredModelOption]
    @Binding var selectedModel: String
    var onSelect: ((DiscoveredModelOption) -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var searchText: String = ""

    private var filteredOptions: [DiscoveredModelOption] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return options }
        return options.filter {
            $0.id.lowercased().contains(q)
                || $0.label.lowercased().contains(q)
                || ($0.provider?.lowercased().contains(q) ?? false)
        }
    }

    var body: some View {
        List {
            ForEach(filteredOptions) { opt in
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    selectedModel = opt.id
                    onSelect?(opt)
                    dismiss()
                } label: {
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            if !opt.label.isEmpty && opt.label != opt.id {
                                Text(opt.label)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Text(opt.id)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            } else {
                                Text(opt.id)
                                    .font(.footnote.monospaced().weight(opt.id == selectedModel ? .semibold : .regular))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.85)
                                    .truncationMode(.middle)
                                if let provider = opt.provider, !provider.isEmpty {
                                    Text(provider)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        if opt.id == selectedModel {
                            Image(systemName: "checkmark")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                        }
                    }
                    .padding(.vertical, 2)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .listStyle(.insetGrouped)
        .searchable(
            text: $searchText,
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: "搜索模型名称"
        )
        .navigationTitle("选择模型 (\(options.count))")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Model Endpoint Native Editor Sheet

private struct ModelEndpointEditorSheet: View {
    let existing: ModelEndpointView?
    let store: TelosStore
    @Environment(\.dismiss) private var dismiss

    @State private var didHydrate: Bool = false
    @State private var name: String = ""
    @State private var protocolType: String = "openai"
    @State private var baseUrl: String = "https://api.openai.com/v1"
    @State private var apiKey: String = ""
    @State private var model: String = ""
    @State private var tier: String = "balanced"
    @State private var enabled: Bool = true
    @State private var discovered: [DiscoveredModelOption] = []
    @State private var discoverFailed: Bool = false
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

                Section("模型选择") {
                    Button {
                        Task { await discoverModels() }
                    } label: {
                        HStack {
                            Label(
                                discovered.isEmpty ? "拉取网关可用模型列表" : "刷新可用模型列表",
                                systemImage: "arrow.triangle.2.circlepath"
                            )
                            Spacer()
                            if busyAction == "discover" { ProgressView() }
                        }
                    }
                    .disabled(busyAction != nil || baseUrl.trimmingCharacters(in: .whitespaces).isEmpty)

                    if !discovered.isEmpty {
                        NavigationLink {
                            DiscoveredModelPickerView(
                                options: discovered,
                                selectedModel: $model,
                                onSelect: { chosen in
                                    let prevModel = model
                                    if name.trimmingCharacters(in: .whitespaces).isEmpty || name == prevModel {
                                        name = chosen.id
                                    }
                                    model = chosen.id
                                    // 编辑既有接口时，选中模型后立即自动切换并持久化生效，无需再手动点保存
                                    if existing != nil {
                                        Task {
                                            await saveModel(dismissSheet: false, showSwitchToast: true)
                                        }
                                    }
                                }
                            )
                        } label: {
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack(spacing: 6) {
                                        Text("当前选择模型")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                        Text("\(discovered.count) 可选")
                                            .font(.caption2.monospacedDigit().weight(.semibold))
                                            .foregroundStyle(.secondary)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 1.5)
                                            .background(Color.secondary.opacity(0.14), in: Capsule())
                                    }
                                    Text(model.isEmpty ? "点此选择模型" : model)
                                        .font(.subheadline.monospaced().weight(.semibold))
                                        .foregroundStyle(model.isEmpty ? .secondary : .primary)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                }
                                Spacer()
                            }
                            .padding(.vertical, 2)
                        }
                    } else if !model.isEmpty && !discoverFailed {
                        HStack {
                            Text("当前模型")
                                .font(.subheadline)
                            Spacer()
                            Text(model)
                                .font(.footnote.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }

                    // 仅当网关不支持 /v1/models 拉取失败且无任何候选模型时，才展示备用填写框
                    if discovered.isEmpty && discoverFailed {
                        TextField("该网关未返回列表，请填写模型名称", text: $model)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(.footnote.monospaced())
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
                    Button(existing == nil ? "取消" : "关闭") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task { await saveModel(dismissSheet: true, showSwitchToast: false) }
                    }
                    .disabled(busyAction != nil || model.trimmingCharacters(in: .whitespaces).isEmpty || baseUrl.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .onAppear {
                guard !didHydrate else { return }
                didHydrate = true
                if let ex = existing {
                    name = ex.name
                    protocolType = ex.protocolType
                    baseUrl = ex.baseUrl
                    model = ex.model
                    tier = ex.tier
                    enabled = ex.enabled
                    discovered = ex.availableModels
                    if ex.availableModels.isEmpty {
                        Task { await discoverModels() }
                    }
                }
            }
        }
    }

    private func discoverModels() async {
        busyAction = "discover"
        defer { busyAction = nil }
        let res = await store.discoverModelOptions(
            protocolType: protocolType,
            baseUrl: baseUrl,
            apiKey: apiKey.isEmpty ? nil : apiKey,
            endpointId: existing?.id
        )
        if res.ok && !res.models.isEmpty {
            discoverFailed = false
            discovered = res.models
            if model.isEmpty, let first = res.models.first {
                model = first.id
            }
            statusNote = "已同步 \(res.models.count) 个可用模型（\(Int(res.latencyMs))ms）"
        } else {
            discoverFailed = true
            statusNote = res.error ?? "未发现可用模型"
        }
    }

    private func testConnection() async {
        busyAction = "test"
        defer { busyAction = nil }
        let res = await store.testModelEndpoint(
            protocolType: protocolType,
            baseUrl: baseUrl,
            apiKey: apiKey.isEmpty ? nil : apiKey,
            endpointId: existing?.id,
            model: model
        )
        statusNote = res.ok ? "连通正常（\(Int(res.latencyMs))ms）：\(res.reply ?? "OK")" : "测试失败：\(res.error ?? "未知错误")"
    }

    private func saveModel(dismissSheet: Bool = true, showSwitchToast: Bool = false) async {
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
        let cleanModel = model.trimmingCharacters(in: .whitespaces)
        let cleanName = name.trimmingCharacters(in: .whitespaces)
        let item = ModelEndpointInput(
            id: existing?.id,
            name: cleanName.isEmpty ? cleanModel : cleanName,
            protocolType: protocolType,
            baseUrl: baseUrl.trimmingCharacters(in: .whitespaces),
            apiKey: apiKey.isEmpty ? nil : apiKey,
            model: cleanModel,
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
        if ok {
            if showSwitchToast {
                statusNote = "已自动切换并保存模型：\(cleanModel)"
                store.showToast(level: "info", text: "已切换模型：\(cleanModel)")
            }
            if dismissSheet {
                dismiss()
            }
        }
    }
}

// MARK: - MCP Extension Editor Sheet

private struct McpServerEditorSheet: View {
    let existing: ExternalServerView?
    let store: TelosStore
    var onDelete: ((String) -> Void)? = nil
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
                Section("扩展类型与接口地址") {
                    Picker("扩展类别", selection: $kind) {
                        Text("标准工具插件").tag("mcp")
                        Text("跨机执行节点").tag("device")
                    }
                    .pickerStyle(.segmented)

                    TextField("扩展名称（如 GitHub MCP / 搜索服务）", text: $name)
                    TextField("Streamable HTTP 地址", text: $url)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.footnote.monospaced())
                    SecureField(existing?.hasToken == true ? "已保存 Bearer Token（留空保持不变）" : "Bearer Token（可选）", text: $bearerToken)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("用途说明（帮助助手理解何时调用）", text: $descriptionText)
                }

                Section("安全与连通测试") {
                    Toggle("调用前需要人工批准", isOn: $needsApproval)
                    Toggle("启用该扩展", isOn: $enabled)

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

                if let ex = existing, !ex.tools.isEmpty {
                    Section("已同步工具 (\(ex.tools.count))") {
                        ForEach(ex.tools) { tool in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(tool.name)
                                    .font(.caption.monospaced().weight(.semibold))
                                if !tool.description.isEmpty {
                                    Text(tool.description)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(2)
                                }
                            }
                        }
                    }
                }

                if let ex = existing, let onDelete {
                    Section {
                        Button(role: .destructive) {
                            onDelete(ex.id)
                            dismiss()
                        } label: {
                            Label("断开并移除该连接器", systemImage: "trash")
                        }
                    }
                }
            }
            .navigationTitle(existing == nil ? "手动添加连接器" : exNameTitle)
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

    private var exNameTitle: String {
        existing?.name ?? "连接器详情"
    }

    private func probeNow() async {
        busy = true
        defer { busy = false }
        let res = await store.probeExternalConnector(
            serverId: existing?.id,
            url: url.trimmingCharacters(in: .whitespaces),
            bearerToken: bearerToken.isEmpty ? nil : bearerToken
        )
        statusNote = res.ok ? "探测成功：共发现 \(res.tools.count) 个工具（\(Int(res.latencyMs))ms）" : "探测失败：\(res.error ?? "未知错误")"
        await store.refreshSettings()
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

// MARK: - Native CoreImage QR Generator Sheet (Shared with AssistantProfileSheet)

struct GeneratePairQRSheet: View {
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
