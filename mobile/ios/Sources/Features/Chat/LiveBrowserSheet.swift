import SwiftUI
import UIKit
import WebKit

struct LiveBrowserSheet: View {
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss

    @State private var frameImage: UIImage?
    @State private var lastLoadedFrameSeq: Int = -1
    @State private var urlInput: String = ""
    @State private var typeInput: String = ""
    @State private var manualInputBarOpen: Bool = false
    @State private var showKeychainLoginSheet: Bool = false
    @State private var zoomScale: CGFloat = 1.0
    @State private var zoomCommand: ZoomCommand?
    @State private var lastTapMarker: TapMarker?
    @State private var observeModeHintVisible: Bool = false
    @State private var hintHideTask: Task<Void, Never>?
    @State private var isActing: Bool = false
    @FocusState private var urlFieldFocused: Bool
    @FocusState private var webInputFocused: Bool

    private var isUserControl: Bool {
        store.liveBrowser?.controlMode == "user"
    }

    private var isBrowserActive: Bool {
        store.liveBrowser?.active == true
    }

    private var focusedWebInput: BrowserFocusedInput? {
        guard isUserControl else { return nil }
        return store.liveBrowser?.focusedInput
    }

    private var shouldShowWebInputBar: Bool {
        isUserControl && (focusedWebInput != nil || manualInputBarOpen)
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                // Address & Navigation Controls (Liquid Glass Cluster)
                TelosGlassCluster(spacing: 8) {
                    HStack(spacing: 8) {
                        Button {
                            Task { await performActionAndRefresh(LiveBrowserActionPayload(action: "back")) }
                        } label: {
                            Image(systemName: "chevron.left")
                        }
                        .telosGlassButtonStyle()

                        TextField("输入网址打开页面…", text: $urlInput)
                            .focused($urlFieldFocused)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .font(.footnote.monospaced())
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .telosGlassCapsule(interactive: true)
                            .onSubmit {
                                let target = urlInput.trimmingCharacters(in: .whitespacesAndNewlines)
                                guard !target.isEmpty else { return }
                                urlFieldFocused = false
                                Task {
                                    await performActionAndRefresh(LiveBrowserActionPayload(action: "open", url: target))
                                }
                            }

                        Button {
                            Task { await performActionAndRefresh(LiveBrowserActionPayload(action: "reload")) }
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }
                        .telosGlassButtonStyle()
                    }
                }
                .padding(.horizontal, 12)

                // Control Mode Status Strip
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(isBrowserActive ? (isUserControl ? Color.orange : Color.green) : Color.secondary)
                            .frame(width: 7, height: 7)
                        Text(
                            !isBrowserActive
                                ? "浏览器待命"
                                : (isUserControl ? "已接管 · 点击网页输入框即自动弹键盘" : "只读观察中 · 双指缩放/双击放大查看")
                        )
                        .font(.caption.weight(.medium))
                        .foregroundStyle(isUserControl ? Color.orange : .secondary)
                        .lineLimit(1)
                    }

                    Spacer()

                    if isActing {
                        ProgressView()
                            .controlSize(.mini)
                    } else if let actionText = store.liveBrowser?.lastAction, !actionText.isEmpty {
                        Text(actionText)
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                            .lineLimit(1)
                    }
                }
                .padding(.horizontal, 14)

                // Live Zoomable & Pannable Viewport Canvas
                ZStack {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .fill(Color.black.opacity(0.94))

                    if let img = frameImage {
                        ZoomableBrowserCanvasView(
                            image: img,
                            isUserControl: isUserControl,
                            tapMarker: lastTapMarker,
                            zoomCommand: zoomCommand,
                            onZoomScaleChanged: { nextScale in
                                if abs(nextScale - zoomScale) > 0.01 {
                                    zoomScale = nextScale
                                }
                            },
                            onTapContent: { xRatio, yRatio in
                                handleCanvasTap(xRatio: xRatio, yRatio: yRatio)
                            }
                        )
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    } else {
                        VStack(spacing: 10) {
                            Image(systemName: "globe.americas.fill")
                                .font(.system(size: 38))
                                .foregroundStyle(.white.opacity(0.5))
                            Text(isBrowserActive ? "正在同步实时浏览器画面…" : "电脑端受控浏览器当前未打开页面")
                                .font(.footnote)
                                .foregroundStyle(.white.opacity(0.75))
                            Text("遇到 GitHub 等站点登录时，点击下方「钥匙串登录」可直接调用苹果保存的密码与二次验证码自动填充")
                                .font(.caption2)
                                .foregroundStyle(.white.opacity(0.45))
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 24)
                        }
                    }

                    // Non-intrusive hint when tapping screen in observe mode
                    if observeModeHintVisible && !isUserControl {
                        VStack {
                            HStack(spacing: 6) {
                                Image(systemName: "hand.raised.fill")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                                Text("当前为只读观察模式，请点下方「接管操作」或「钥匙串登录」")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(.white)
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(.ultraThinMaterial, in: Capsule())
                            .overlay(Capsule().strokeBorder(Color.white.opacity(0.18), lineWidth: 0.7))
                            .padding(.top, 10)
                            Spacer()
                        }
                        .transition(.move(edge: .top).combined(with: .opacity))
                        .allowsHitTesting(false)
                    }

                    // Floating Zoom Controls (bottom-right)
                    if frameImage != nil {
                        VStack {
                            Spacer()
                            HStack {
                                Spacer()
                                TelosGlassCluster(spacing: 4) {
                                    HStack(spacing: 4) {
                                        Button {
                                            stepZoom(by: -0.5)
                                        } label: {
                                            Image(systemName: "minus")
                                                .font(.caption.weight(.bold))
                                                .frame(width: 28, height: 28)
                                        }
                                        .buttonStyle(.plain)
                                        .foregroundStyle(zoomScale <= 1.02 ? .secondary : .primary)
                                        .disabled(zoomScale <= 1.02)
                                        .accessibilityLabel("缩小画面")

                                        Button {
                                            triggerZoom(to: 1.0)
                                        } label: {
                                            Text("\(Int((zoomScale * 100).rounded()))%")
                                                .font(.caption2.monospacedDigit().weight(.semibold))
                                                .frame(minWidth: 40, minHeight: 28)
                                        }
                                        .buttonStyle(.plain)
                                        .foregroundStyle(.primary)
                                        .accessibilityLabel("重置缩放")

                                        Button {
                                            stepZoom(by: 0.5)
                                        } label: {
                                            Image(systemName: "plus")
                                                .font(.caption.weight(.bold))
                                                .frame(width: 28, height: 28)
                                        }
                                        .buttonStyle(.plain)
                                        .foregroundStyle(zoomScale >= 4.95 ? .secondary : .primary)
                                        .disabled(zoomScale >= 4.95)
                                        .accessibilityLabel("放大画面")
                                    }
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .telosGlassCapsule(interactive: true)
                                }
                                .padding(10)
                            }
                        }
                    }
                }
                .overlay {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(
                            isUserControl ? Color.orange.opacity(0.85) : Color.primary.opacity(0.10),
                            lineWidth: isUserControl ? 1.8 : 0.8
                        )
                        .allowsHitTesting(false)
                }
                .padding(.horizontal, 12)
                .animation(.easeOut(duration: 0.2), value: observeModeHintVisible)

                // Remote Takeover, Keychain Login & Smart Auto-Pop Input Controls (无易误触关闭叉号！)
                VStack(spacing: 8) {
                    HStack(spacing: 8) {
                        Button {
                            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                            observeModeHintVisible = false
                            if isUserControl {
                                webInputFocused = false
                                manualInputBarOpen = false
                                Task {
                                    await performActionAndRefresh(LiveBrowserActionPayload(action: "handback"))
                                    store.showToast(level: "info", text: "已交还给助手，正在自动继续处理…")
                                    try? await Task.sleep(for: .milliseconds(320))
                                    dismiss()
                                }
                            } else {
                                Task {
                                    await performActionAndRefresh(LiveBrowserActionPayload(action: "takeover"))
                                }
                            }
                        } label: {
                            Label(
                                isUserControl ? "交还给助手" : "接管操作",
                                systemImage: isUserControl ? "person.wave.2.fill" : "hand.tap.fill"
                            )
                            .font(.footnote.weight(.semibold))
                        }
                        .telosGlassButtonStyle(prominent: true)
                        .tint(isUserControl ? .orange : .accentColor)

                        // 原生苹果钥匙串 + 2FA 验证码一键登录同步
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            showKeychainLoginSheet = true
                        } label: {
                            Label("钥匙串登录", systemImage: "key.fill")
                                .font(.footnote.weight(.semibold))
                        }
                        .telosGlassButtonStyle()

                        Spacer()

                        TelosGlassCluster(spacing: 6) {
                            HStack(spacing: 6) {
                                Button {
                                    Task { await performActionAndRefresh(LiveBrowserActionPayload(action: "scroll", deltaY: -380)) }
                                } label: {
                                    Image(systemName: "arrow.up")
                                }
                                .telosGlassButtonStyle()
                                .accessibilityLabel("向上滚动网页")

                                Button {
                                    Task { await performActionAndRefresh(LiveBrowserActionPayload(action: "scroll", deltaY: 380)) }
                                } label: {
                                    Image(systemName: "arrow.down")
                                }
                                .telosGlassButtonStyle()
                                .accessibilityLabel("向下滚动网页")

                                if isUserControl {
                                    Button {
                                        manualInputBarOpen.toggle()
                                        webInputFocused = manualInputBarOpen
                                    } label: {
                                        Image(systemName: webInputFocused ? "keyboard.chevron.compact.down" : "keyboard")
                                    }
                                    .telosGlassButtonStyle()
                                    .accessibilityLabel("切换键盘输入条")
                                }
                            }
                        }
                    }

                    // Muse 风格：点击网页内输入框后自动弹出手机键盘，并自动绑定密码/短信验证码类型
                    if shouldShowWebInputBar {
                        smartWebInputBar
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
                .animation(.spring(response: 0.26, dampingFraction: 0.86), value: shouldShowWebInputBar)
            }
            .navigationTitle(store.liveBrowser?.title.isEmpty == false ? store.liveBrowser!.title : "实时浏览器视窗")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Menu {
                        Button {
                            Task { await performActionAndRefresh(LiveBrowserActionPayload(action: "forward")) }
                        } label: {
                            Label("前进一页", systemImage: "chevron.right")
                        }

                        Button {
                            showKeychainLoginSheet = true
                        } label: {
                            Label("用本机苹果钥匙串登录此网站", systemImage: "key.fill")
                        }

                        if isBrowserActive {
                            Divider()
                            Button(role: .destructive) {
                                Task {
                                    webInputFocused = false
                                    manualInputBarOpen = false
                                    await store.performBrowserAction(LiveBrowserActionPayload(action: "close"))
                                    frameImage = nil
                                    lastLoadedFrameSeq = -1
                                    triggerZoom(to: 1.0)
                                }
                            } label: {
                                Label("关闭并释放后台浏览器", systemImage: "power")
                            }
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                }

                ToolbarItem(placement: .confirmationAction) {
                    Button("收起") { dismiss() }
                }
            }
            .sheet(isPresented: $showKeychainLoginSheet) {
                KeychainWebLoginSheet(
                    initialURLString: currentTargetURLString,
                    store: store,
                    onSyncedAndHandedBack: {
                        dismiss()
                    }
                )
            }
            .task {
                if let u = store.liveBrowser?.url, !u.isEmpty {
                    urlInput = u
                }
                await pollFramesLoop()
            }
            .onChange(of: store.liveBrowser?.url) { _, nextUrl in
                if !urlFieldFocused, let nextUrl, !nextUrl.isEmpty {
                    urlInput = nextUrl
                }
            }
            .onChange(of: store.liveBrowser?.focusedInput) { _, nextFocused in
                guard isUserControl, let nextFocused else { return }
                if nextFocused.inputType != "password" {
                    typeInput = nextFocused.value ?? ""
                } else {
                    typeInput = ""
                }
                // 点击网页上的输入框后立即自动弹出手机键盘，无需二次点按输入框！
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                    webInputFocused = true
                }
            }
            .onDisappear {
                hintHideTask?.cancel()
            }
        }
    }

    private var currentTargetURLString: String {
        let live = store.liveBrowser?.url.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !live.isEmpty && live != "about:blank" { return live }
        let typed = urlInput.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty {
            return typed.contains("://") ? typed : "https://\(typed)"
        }
        return "https://github.com/login"
    }

    @ViewBuilder
    private var smartWebInputBar: some View {
        let kind = focusedWebInput?.inputType ?? "text"
        let fieldHint: String = {
            if let lbl = focusedWebInput?.label, !lbl.isEmpty { return lbl }
            if let ph = focusedWebInput?.placeholder, !ph.isEmpty { return ph }
            switch kind {
            case "password": return "密码输入框"
            case "otp": return "二次验证码输入框"
            case "email": return "邮箱输入框"
            default: return "网页焦点输入框"
            }
        }()

        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: kind == "password" ? "lock.fill" : (kind == "otp" ? "number.circle.fill" : "character.cursor.ibeam"))
                    .font(.caption2)
                    .foregroundStyle(.orange)
                Text("正在输入：\(fieldHint)")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                if kind == "password" || kind == "otp" || focusedWebInput?.autocomplete == "username" {
                    Button {
                        webInputFocused = false
                        showKeychainLoginSheet = true
                    } label: {
                        Label("调用苹果钥匙串自动填充", systemImage: "key.fill")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 4)

            HStack(spacing: 8) {
                Group {
                    if kind == "password" {
                        SecureField(fieldHint, text: $typeInput)
                            .textContentType(.password)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } else if kind == "otp" {
                        TextField("输入或点键盘上方验证码自动填入", text: $typeInput)
                            .keyboardType(.numberPad)
                            .textContentType(.oneTimeCode)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } else if kind == "email" {
                        TextField(fieldHint, text: $typeInput)
                            .keyboardType(.emailAddress)
                            .textContentType(.username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } else if kind == "tel" {
                        TextField(fieldHint, text: $typeInput)
                            .keyboardType(.phonePad)
                            .textContentType(.telephoneNumber)
                    } else if kind == "url" {
                        TextField(fieldHint, text: $typeInput)
                            .keyboardType(.URL)
                            .textContentType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } else if focusedWebInput?.autocomplete == "username" {
                        TextField(fieldHint, text: $typeInput)
                            .textContentType(.username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } else {
                        TextField(fieldHint, text: $typeInput)
                    }
                }
                .focused($webInputFocused)
                .submitLabel(.go)
                .onSubmit {
                    submitWebInput(pressEnter: true)
                }
                .font(.footnote)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                Button {
                    submitWebInput(pressEnter: false)
                } label: {
                    Text("填入")
                        .font(.footnote.weight(.medium))
                }
                .buttonStyle(.bordered)

                Button {
                    submitWebInput(pressEnter: true)
                } label: {
                    Image(systemName: "return")
                        .font(.footnote.weight(.bold))
                }
                .buttonStyle(.borderedProminent)
                .accessibilityLabel("填入并回车提交")
            }
        }
    }

    private func submitWebInput(pressEnter: Bool) {
        let text = typeInput
        if focusedWebInput?.inputType == "password" || pressEnter {
            typeInput = ""
        }
        if pressEnter {
            webInputFocused = false
            manualInputBarOpen = false
        }
        Task {
            await performActionAndRefresh(
                LiveBrowserActionPayload(action: "fill_active", text: text, submit: pressEnter)
            )
        }
    }

    private func stepZoom(by delta: CGFloat) {
        let clamped = min(5.0, max(1.0, ((zoomScale + delta) * 2).rounded() / 2))
        triggerZoom(to: clamped)
    }

    private func triggerZoom(to targetScale: CGFloat) {
        let clamped = min(5.0, max(1.0, targetScale))
        zoomScale = clamped
        zoomCommand = ZoomCommand(scale: clamped)
    }

    private func handleCanvasTap(xRatio: Double, yRatio: Double) {
        guard isUserControl else {
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            observeModeHintVisible = true
            hintHideTask?.cancel()
            hintHideTask = Task {
                try? await Task.sleep(for: .seconds(2.2))
                guard !Task.isCancelled else { return }
                observeModeHintVisible = false
            }
            return
        }

        UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
        let marker = TapMarker(xRatio: xRatio, yRatio: yRatio)
        lastTapMarker = marker
        Task {
            await performActionAndRefresh(
                LiveBrowserActionPayload(action: "click", xRatio: xRatio, yRatio: yRatio)
            )
            // 若点击网页后焦点落在了可编辑输入框上，立即自动弹出系统键盘！
            if let focused = store.liveBrowser?.focusedInput {
                if focused.inputType != "password" {
                    typeInput = focused.value ?? ""
                } else {
                    typeInput = ""
                }
                webInputFocused = true
            } else if !manualInputBarOpen {
                webInputFocused = false
            }
            try? await Task.sleep(for: .milliseconds(350))
            if lastTapMarker?.id == marker.id {
                lastTapMarker = nil
            }
        }
    }

    private func performActionAndRefresh(_ payload: LiveBrowserActionPayload) async {
        isActing = true
        defer { isActing = false }
        await store.performBrowserAction(payload)
        await fetchLatestFrame(forceRefresh: false)
    }

    private func fetchLatestFrame(forceRefresh: Bool) async {
        guard let api = store.api, store.liveBrowser?.active == true else { return }
        let seq = store.liveBrowser?.frameSeq ?? 0
        if !forceRefresh && seq == lastLoadedFrameSeq && frameImage != nil && store.liveBrowser?.loading != true {
            return
        }
        let path = forceRefresh
            ? "/api/live/browser/frame?refresh=1&seq=\(seq)"
            : "/api/live/browser/frame?clientSeq=\(lastLoadedFrameSeq)&seq=\(seq)"
        if let data = try? await api.fetchAuthorizedData(pathOrURL: path, timeout: 6),
           !data.isEmpty,
           let img = UIImage(data: data) {
            frameImage = img
            lastLoadedFrameSeq = store.liveBrowser?.frameSeq ?? seq
        }
    }

    private func pollFramesLoop() async {
        // 首次打开面板时主动拉取一张最新画面
        if store.liveBrowser?.active == true {
            await fetchLatestFrame(forceRefresh: true)
        }
        while !Task.isCancelled {
            if let api = store.api, !showKeychainLoginSheet {
                if let state: LiveBrowserState = try? await api.request(path: "/api/live/browser", timeout: 5) {
                    store.liveBrowser = state
                }
                if store.liveBrowser?.active == true && !isActing {
                    // 仅当页面加载中或 frameSeq 变化时才传输新图片帧，静止页面零流量浪费
                    let needForce = store.liveBrowser?.loading == true || frameImage == nil
                    await fetchLatestFrame(forceRefresh: needForce)
                }
            }
            try? await Task.sleep(for: .milliseconds(900))
        }
    }
}

// MARK: - Native iPhone WKWebView Keychain + 2FA TOTP Login & Cookie Sync Bridge

private struct KeychainWebLoginSheet: View {
    let initialURLString: String
    @Bindable var store: TelosStore
    let onSyncedAndHandedBack: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var currentURLString: String = ""
    @State private var pageTitle: String = ""
    @State private var isLoading: Bool = true
    @State private var isSyncing: Bool = false
    @State private var webHolder = KeychainWebViewHolder()

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Image(systemName: "lock.shield.fill")
                        .font(.caption)
                        .foregroundStyle(.green)
                    Text("iPhone 本机安全登录：支持 Face ID 自动填充密码、通行密钥及苹果内置 6 位二次验证码，登录完成后点右上角同步给助手")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(Color(.secondarySystemGroupedBackground))

                KeychainLoginWebViewRepresentable(
                    initialURLString: initialURLString,
                    holder: webHolder,
                    currentURLString: $currentURLString,
                    pageTitle: $pageTitle,
                    isLoading: $isLoading
                )
            }
            .navigationTitle(pageTitle.isEmpty ? "钥匙串快捷登录" : pageTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                        .disabled(isSyncing)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await syncCookiesAndHandback() }
                    } label: {
                        if isSyncing {
                            ProgressView().controlSize(.small)
                        } else {
                            Text("同步并交还助手")
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(isSyncing)
                }
            }
        }
    }

    private static func registrableSuffix(for host: String) -> String {
        let clean = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        let parts = clean.split(separator: ".").map(String.init)
        guard parts.count >= 2 else { return clean }
        let twoPartTLDs: Set<String> = ["co.uk", "com.cn", "net.cn", "org.cn", "gov.cn", "co.jp", "com.hk", "com.tw", "com.au"]
        let lastTwo = "\(parts[parts.count - 2]).\(parts[parts.count - 1])"
        if twoPartTLDs.contains(lastTwo), parts.count >= 3 {
            return "\(parts[parts.count - 3]).\(lastTwo)"
        }
        return lastTwo
    }

    private func syncCookiesAndHandback() async {
        isSyncing = true
        defer { isSyncing = false }

        let finalURL = webHolder.webView?.url?.absoluteString ?? (currentURLString.isEmpty ? initialURLString : currentURLString)
        let targetHost = URL(string: finalURL)?.host?.lowercased() ?? URL(string: initialURLString)?.host?.lowercased() ?? ""
        let rootDomain = Self.registrableSuffix(for: targetHost)

        let allCookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
        let matchedCookies: [BrowserCookieInput] = allCookies.compactMap { c in
            let cookieHost = c.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
            if !rootDomain.isEmpty {
                let matches = cookieHost == rootDomain || cookieHost.hasSuffix(".\(rootDomain)") || targetHost.hasSuffix(".\(cookieHost)")
                if !matches { return nil }
            }
            var sameSiteStr: String? = nil
            if let policy = c.sameSitePolicy {
                if policy == .sameSiteLax { sameSiteStr = "Lax" }
                else if policy == .sameSiteStrict { sameSiteStr = "Strict" }
            }
            return BrowserCookieInput(
                name: c.name,
                value: c.value,
                domain: c.domain,
                path: c.path,
                secure: c.isSecure,
                httpOnly: c.isHTTPOnly,
                sameSite: sameSiteStr,
                expires: c.expiresDate?.timeIntervalSince1970
            )
        }

        await store.performBrowserAction(
            LiveBrowserActionPayload(
                action: "sync_cookies",
                url: finalURL,
                cookies: matchedCookies,
                autoHandback: true
            )
        )
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        store.showToast(level: "info", text: "已同步 \(matchedCookies.count) 项登录凭证并交还助手继续执行")
        dismiss()
        onSyncedAndHandedBack()
    }
}

private final class KeychainWebViewHolder {
    weak var webView: WKWebView?
}

private struct KeychainLoginWebViewRepresentable: UIViewRepresentable {
    let initialURLString: String
    let holder: KeychainWebViewHolder
    @Binding var currentURLString: String
    @Binding var pageTitle: String
    @Binding var isLoading: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.allowsInlineMediaPlayback = true
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = true

        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.navigationDelegate = context.coordinator
        wv.uiDelegate = context.coordinator
        wv.allowsBackForwardNavigationGestures = true
        holder.webView = wv

        if let u = URL(string: initialURLString) {
            wv.load(URLRequest(url: u))
        }
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.parent = self
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: KeychainLoginWebViewRepresentable

        init(parent: KeychainLoginWebViewRepresentable) {
            self.parent = parent
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            DispatchQueue.main.async {
                self.parent.isLoading = true
                if let u = webView.url?.absoluteString {
                    self.parent.currentURLString = u
                }
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            DispatchQueue.main.async {
                self.parent.isLoading = false
                self.parent.currentURLString = webView.url?.absoluteString ?? self.parent.currentURLString
                self.parent.pageTitle = webView.title ?? ""
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            DispatchQueue.main.async {
                self.parent.isLoading = false
            }
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if navigationAction.targetFrame == nil, let req = navigationAction.request.url {
                webView.load(URLRequest(url: req))
            }
            return nil
        }
    }
}

// MARK: - Native UIScrollView Pinch-to-Zoom, Pan & Pixel-Exact Tap Canvas

private struct ZoomCommand: Equatable {
    let id = UUID()
    let scale: CGFloat
}

private struct TapMarker: Equatable {
    let id = UUID()
    let xRatio: Double
    let yRatio: Double
}

private struct ZoomableBrowserCanvasView: UIViewRepresentable {
    let image: UIImage
    let isUserControl: Bool
    let tapMarker: TapMarker?
    let zoomCommand: ZoomCommand?
    let onZoomScaleChanged: (CGFloat) -> Void
    let onTapContent: (Double, Double) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> BrowserCanvasContainerView {
        let container = BrowserCanvasContainerView()
        let scrollView = container.scrollView
        scrollView.delegate = context.coordinator
        scrollView.minimumZoomScale = 1.0
        scrollView.maximumZoomScale = 5.0
        scrollView.bouncesZoom = true
        scrollView.showsHorizontalScrollIndicator = true
        scrollView.showsVerticalScrollIndicator = true
        scrollView.indicatorStyle = .white
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.backgroundColor = .clear

        let imageView = container.imageView
        imageView.contentMode = .scaleToFill
        imageView.isUserInteractionEnabled = true

        let singleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleSingleTap(_:)))
        singleTap.numberOfTapsRequired = 1
        imageView.addGestureRecognizer(singleTap)

        let doubleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleDoubleTap(_:)))
        doubleTap.numberOfTapsRequired = 2
        imageView.addGestureRecognizer(doubleTap)
        singleTap.require(toFail: doubleTap)

        context.coordinator.container = container
        context.coordinator.singleTapRecognizer = singleTap
        context.coordinator.doubleTapRecognizer = doubleTap
        context.coordinator.configureGesturePriority(isUserControl: isUserControl)

        container.updateImage(image)
        return container
    }

    func updateUIView(_ container: BrowserCanvasContainerView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.configureGesturePriority(isUserControl: isUserControl)
        container.updateImage(image)
        container.updateTapMarker(tapMarker)

        if let cmd = zoomCommand, cmd.id != context.coordinator.lastHandledZoomCommandID {
            context.coordinator.lastHandledZoomCommandID = cmd.id
            let target = min(container.scrollView.maximumZoomScale, max(container.scrollView.minimumZoomScale, cmd.scale))
            if abs(container.scrollView.zoomScale - target) > 0.01 {
                container.scrollView.setZoomScale(target, animated: true)
            }
        }
    }

    final class Coordinator: NSObject, UIScrollViewDelegate {
        var parent: ZoomableBrowserCanvasView
        weak var container: BrowserCanvasContainerView?
        weak var singleTapRecognizer: UITapGestureRecognizer?
        weak var doubleTapRecognizer: UITapGestureRecognizer?
        var lastHandledZoomCommandID: UUID?

        init(parent: ZoomableBrowserCanvasView) {
            self.parent = parent
        }

        func configureGesturePriority(isUserControl: Bool) {
            guard let doubleTap = doubleTapRecognizer else { return }
            doubleTap.isEnabled = !isUserControl
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? {
            container?.imageView
        }

        func scrollViewDidZoom(_ scrollView: UIScrollView) {
            container?.centerContentIfNeeded()
            let scale = scrollView.zoomScale
            DispatchQueue.main.async { [weak self] in
                self?.parent.onZoomScaleChanged(scale)
            }
        }

        @objc func handleSingleTap(_ recognizer: UITapGestureRecognizer) {
            guard recognizer.state == .ended,
                  let imageView = container?.imageView,
                  imageView.bounds.width > 1,
                  imageView.bounds.height > 1 else { return }
            let pt = recognizer.location(in: imageView)
            guard pt.x >= 0, pt.y >= 0, pt.x <= imageView.bounds.width, pt.y <= imageView.bounds.height else { return }
            let xr = min(1.0, max(0.0, Double(pt.x / imageView.bounds.width)))
            let yr = min(1.0, max(0.0, Double(pt.y / imageView.bounds.height)))
            parent.onTapContent(xr, yr)
        }

        @objc func handleDoubleTap(_ recognizer: UITapGestureRecognizer) {
            guard recognizer.state == .ended,
                  !parent.isUserControl,
                  let container else { return }
            let scrollView = container.scrollView
            if scrollView.zoomScale > 1.15 {
                scrollView.setZoomScale(1.0, animated: true)
            } else {
                let targetScale: CGFloat = 2.5
                let pt = recognizer.location(in: container.imageView)
                let w = scrollView.bounds.width / targetScale
                let h = scrollView.bounds.height / targetScale
                let rect = CGRect(x: pt.x - w / 2, y: pt.y - h / 2, width: w, height: h)
                scrollView.zoom(to: rect, animated: true)
            }
        }
    }
}

private final class BrowserCanvasContainerView: UIView {
    let scrollView = UIScrollView()
    let imageView = UIImageView()
    private let tapRingView = UIView()
    private var lastBaseImageAspect: CGFloat = 0
    private var lastLayoutSize: CGSize = .zero
    private var activeTapMarker: TapMarker?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        scrollView.frame = bounds
        scrollView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(scrollView)
        scrollView.addSubview(imageView)

        tapRingView.isUserInteractionEnabled = false
        tapRingView.backgroundColor = UIColor.systemOrange.withAlphaComponent(0.24)
        tapRingView.layer.borderColor = UIColor.systemOrange.cgColor
        tapRingView.layer.borderWidth = 2.0
        tapRingView.isHidden = true
        imageView.addSubview(tapRingView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != lastLayoutSize {
            lastLayoutSize = bounds.size
            recomputeBaseImageFrame(preserveZoom: true)
        }
    }

    func updateImage(_ image: UIImage) {
        let aspect = image.size.height > 0 ? image.size.width / image.size.height : (1280.0 / 800.0)
        imageView.image = image
        if abs(aspect - lastBaseImageAspect) > 0.005 || imageView.bounds.isEmpty {
            lastBaseImageAspect = aspect
            recomputeBaseImageFrame(preserveZoom: true)
        }
    }

    func updateTapMarker(_ marker: TapMarker?) {
        guard marker?.id != activeTapMarker?.id else { return }
        activeTapMarker = marker
        guard let marker, !imageView.bounds.isEmpty else {
            tapRingView.isHidden = true
            return
        }
        let scale = max(1.0, scrollView.zoomScale)
        let ringSize = 26.0 / scale
        let cx = CGFloat(marker.xRatio) * imageView.bounds.width
        let cy = CGFloat(marker.yRatio) * imageView.bounds.height
        tapRingView.layer.removeAllAnimations()
        tapRingView.transform = .identity
        tapRingView.bounds = CGRect(x: 0, y: 0, width: ringSize, height: ringSize)
        tapRingView.center = CGPoint(x: cx, y: cy)
        tapRingView.layer.cornerRadius = ringSize / 2
        tapRingView.layer.borderWidth = 2.0 / scale
        tapRingView.alpha = 1.0
        tapRingView.transform = CGAffineTransform(scaleX: 0.65, y: 0.65)
        tapRingView.isHidden = false
        UIView.animate(withDuration: 0.28, delay: 0, options: [.curveEaseOut]) {
            self.tapRingView.transform = CGAffineTransform(scaleX: 1.25, y: 1.25)
            self.tapRingView.alpha = 0.0
        } completion: { _ in
            if self.activeTapMarker?.id == marker.id {
                self.tapRingView.isHidden = true
            }
        }
    }

    private func recomputeBaseImageFrame(preserveZoom: Bool) {
        let availW = bounds.width
        let availH = bounds.height
        guard availW > 1, availH > 1 else { return }
        let aspect = lastBaseImageAspect > 0 ? lastBaseImageAspect : (1280.0 / 800.0)

        let fitW: CGFloat
        let fitH: CGFloat
        if availW / availH > aspect {
            fitH = availH
            fitW = availH * aspect
        } else {
            fitW = availW
            fitH = availW / aspect
        }

        let prevScale = preserveZoom ? scrollView.zoomScale : 1.0
        let prevOffset = scrollView.contentOffset

        scrollView.zoomScale = 1.0
        imageView.frame = CGRect(x: 0, y: 0, width: fitW, height: fitH)
        scrollView.contentSize = imageView.frame.size

        if preserveZoom && prevScale > 1.01 {
            let clamped = min(scrollView.maximumZoomScale, max(scrollView.minimumZoomScale, prevScale))
            scrollView.zoomScale = clamped
            let maxX = max(0, scrollView.contentSize.width - scrollView.bounds.width)
            let maxY = max(0, scrollView.contentSize.height - scrollView.bounds.height)
            scrollView.contentOffset = CGPoint(
                x: min(maxX, max(0, prevOffset.x)),
                y: min(maxY, max(0, prevOffset.y))
            )
        }
        centerContentIfNeeded()
    }

    func centerContentIfNeeded() {
        let boundsSize = scrollView.bounds.size
        let contentSize = scrollView.contentSize
        let horizInset = max(0, (boundsSize.width - contentSize.width) / 2)
        let vertInset = max(0, (boundsSize.height - contentSize.height) / 2)
        scrollView.contentInset = UIEdgeInsets(top: vertInset, left: horizInset, bottom: vertInset, right: horizInset)
    }
}
