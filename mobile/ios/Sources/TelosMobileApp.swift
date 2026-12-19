import AVFoundation
import SwiftUI
import UIKit
import WebKit

@main
struct TelosMobileApp: App {
    var body: some Scene {
        WindowGroup {
            ConnectView()
        }
    }
}

/// 跟踪软键盘遮挡高度，让 WebView 底部输入区始终浮在键盘上方。
final class KeyboardCover: ObservableObject {
    @Published var height: CGFloat = 0

    init() {
        let center = NotificationCenter.default
        center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification,
                           object: nil, queue: .main) { [weak self] note in
            guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            self?.height = Self.covered(frame)
        }
        center.addObserver(forName: UIResponder.keyboardWillHideNotification,
                           object: nil, queue: .main) { [weak self] _ in
            self?.height = 0
        }
    }

    private static func covered(_ frame: CGRect) -> CGFloat {
        guard let window = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .flatMap({ $0.windows })
                .first(where: { $0.isKeyWindow }) else { return 0 }
        return max(0, window.screen.bounds.maxY - frame.minY)
    }
}

enum TelosURLPolicy {
    #if targetEnvironment(simulator)
    static let defaultAddress = "http://localhost:8787"
    #else
    static let defaultAddress: String = {
        if let preset = Bundle.main.object(forInfoDictionaryKey: "TelosDefaultServerURL") as? String,
           !preset.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return preset
        }
        return "http://QZY-MacBook-Pro.local:8787"
    }()
    #endif

    static func parse(_ raw: String) -> URL? {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if !trimmed.contains("://") {
            trimmed = "http://" + trimmed
        }
        guard let components = URLComponents(string: trimmed),
              let url = components.url,
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(),
              !host.isEmpty,
              components.user == nil,
              components.password == nil else {
            return nil
        }
        if scheme == "https" {
            return url
        }
        if scheme == "http", isLocalOrLANHost(host) {
            return url
        }
        return nil
    }

    /// 提取干净的服务根地址（去掉一次性 `/pair?code=...` 参数，避免下次启动重复消费过期配对码）。
    static func cleanOriginString(_ url: URL) -> String {
        guard var comp = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return url.absoluteString
        }
        comp.path = ""
        comp.query = nil
        comp.fragment = nil
        return comp.url?.absoluteString ?? url.absoluteString
    }

    static func isLocalOrLANHost(_ host: String) -> Bool {
        if host == "localhost" || host == "::1" || host.hasSuffix(".local") {
            return true
        }
        let octets = host.split(separator: ".").compactMap { Int($0) }
        guard octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) else { return false }
        if octets[0] == 127 || octets[0] == 10 || octets[0] == 100 { return true }
        if octets[0] == 192 && octets[1] == 168 { return true }
        if octets[0] == 172 && (16...31).contains(octets[1]) { return true }
        return false
    }

    static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        a.scheme?.lowercased() == b.scheme?.lowercased()
            && a.host?.lowercased() == b.host?.lowercased()
            && effectivePort(a) == effectivePort(b)
    }

    private static func effectivePort(_ url: URL) -> Int {
        if let port = url.port { return port }
        return url.scheme?.lowercased() == "https" ? 443 : 80
    }
}

struct ConnectView: View {
    static let launchURL = ProcessInfo.processInfo.environment["TELOS_MOBILE_URL"]
    @AppStorage("telos_server_url") private var savedAddress = TelosURLPolicy.defaultAddress
    @AppStorage("telos_autoconnect") private var autoConnect = false
    @State private var address = ConnectView.launchURL ?? TelosURLPolicy.defaultAddress
    @State private var connectedURL: URL?
    @State private var reloadToken = UUID()
    @State private var errorMessage: String?
    @State private var webLoadError: String?
    @State private var showingScanner = false
    @StateObject private var keyboard = KeyboardCover()

    var body: some View {
        NavigationStack {
            Group {
                if let url = connectedURL {
                    ZStack {
                        Color(red: 244 / 255, green: 248 / 255, blue: 252 / 255)
                            .ignoresSafeArea()

                        TelosWebView(
                            url: url,
                            reloadToken: reloadToken,
                            onLoadSuccess: {
                                webLoadError = nil
                            },
                            onLoadFailure: { err in
                                webLoadError = err
                            }
                        )
                        .ignoresSafeArea(edges: .bottom)
                        .padding(.bottom, keyboard.height)

                        if let webLoadError {
                            VStack(spacing: 14) {
                                Image("MascotAvatar")
                                    .resizable()
                                    .scaledToFit()
                                    .frame(width: 72, height: 72)
                                    .clipShape(Circle())
                                Text("暂时连不上电脑端 Telos")
                                    .font(.headline)
                                Text("\(TelosURLPolicy.cleanOriginString(url))\n\(webLoadError)")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.center)
                                HStack(spacing: 12) {
                                    Button("重试连接") {
                                        self.webLoadError = nil
                                        reloadToken = UUID()
                                    }
                                    .buttonStyle(.borderedProminent)
                                    Button("更换地址") {
                                        autoConnect = false
                                        self.webLoadError = nil
                                        connectedURL = nil
                                    }
                                    .buttonStyle(.bordered)
                                }
                            }
                            .padding(24)
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                            .padding(24)
                        }
                    }
                    .toolbar(.hidden, for: .navigationBar)
                } else {
                    Form {
                        Section {
                            HStack(spacing: 14) {
                                Image("MascotAvatar")
                                    .resizable()
                                    .scaledToFit()
                                    .frame(width: 58, height: 58)
                                    .clipShape(Circle())
                                    .shadow(color: .blue.opacity(0.18), radius: 8, y: 4)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("Telos 个人助手")
                                        .font(.headline)
                                    Text("连接你电脑上的 Telos 守护进程，跨端同步对话、事务与审批。")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .padding(.vertical, 4)
                        }

                        Section("连接方式") {
                            Button {
                                showingScanner = true
                            } label: {
                                Label("扫描电脑端配对二维码（推荐）", systemImage: "qrcode.viewfinder")
                                    .font(.body.weight(.medium))
                            }

                            TextField("例如 http://192.168.1.12:8787", text: $address, axis: .vertical)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                .accessibilityIdentifier("serverAddress")

                            if let errorMessage {
                                Text(errorMessage)
                                    .font(.footnote)
                                    .foregroundStyle(.red)
                                    .accessibilityIdentifier("connectionError")
                            }

                            Button {
                                connect(raw: address)
                            } label: {
                                Text("直接连接")
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.borderedProminent)
                            .accessibilityIdentifier("connectButton")
                        }

                        Section("快捷地址") {
                            Button("我的 MacBook (\(TelosURLPolicy.defaultAddress))") {
                                address = TelosURLPolicy.defaultAddress
                                errorMessage = nil
                                connect(raw: TelosURLPolicy.defaultAddress)
                            }
                            #if targetEnvironment(simulator)
                            Button("本机模拟器 (http://localhost:8787)") {
                                address = "http://localhost:8787"
                                errorMessage = nil
                            }
                            #endif
                        }
                    }
                    .navigationTitle("连接 Telos")
                    .navigationBarTitleDisplayMode(.inline)
                }
            }
            .sheet(isPresented: $showingScanner) {
                QRScannerSheet { scanned in
                    showingScanner = false
                    address = scanned
                    connect(raw: scanned)
                }
            }
            .task {
                if let launch = ConnectView.launchURL {
                    address = launch
                    connect(raw: launch)
                } else {
                    if savedAddress == "http://localhost:8787" {
                        #if !targetEnvironment(simulator)
                        savedAddress = TelosURLPolicy.defaultAddress
                        #endif
                    }
                    address = savedAddress
                    if autoConnect, connectedURL == nil {
                        connect(raw: savedAddress)
                    }
                }
            }
        }
    }

    private func connect(raw: String) {
        guard let url = TelosURLPolicy.parse(raw) else {
            errorMessage = "请输入局域网 / Tailscale 地址（如 http://192.168.1.12:8787）或自托管 HTTPS 地址。"
            return
        }
        errorMessage = nil
        webLoadError = nil
        savedAddress = TelosURLPolicy.cleanOriginString(url)
        autoConnect = true
        connectedURL = url
    }
}

struct TelosWebView: UIViewRepresentable {
    let url: URL
    let reloadToken: UUID
    let onLoadSuccess: () -> Void
    let onLoadFailure: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(originURL: url, onLoadSuccess: onLoadSuccess, onLoadFailure: onLoadFailure)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        // 允许小海豚五态伴侣视频在 iPhone WebView 内联静音自动循环播放，不弹出系统全屏播放器
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []

        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = true
        view.isOpaque = false
        view.backgroundColor = UIColor(red: 244 / 255, green: 248 / 255, blue: 252 / 255, alpha: 1)
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.keyboardDismissMode = .interactive

        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.handlePullRefresh(_:)), for: .valueChanged)
        view.scrollView.refreshControl = refresh

        context.coordinator.webView = view
        context.coordinator.lastReloadToken = reloadToken
        view.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 12))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.originURL = url
        if context.coordinator.lastReloadToken != reloadToken {
            context.coordinator.lastReloadToken = reloadToken
            view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var originURL: URL
        let onLoadSuccess: () -> Void
        let onLoadFailure: (String) -> Void
        weak var webView: WKWebView?
        var lastReloadToken: UUID?

        init(originURL: URL, onLoadSuccess: @escaping () -> Void, onLoadFailure: @escaping (String) -> Void) {
            self.originURL = originURL
            self.onLoadSuccess = onLoadSuccess
            self.onLoadFailure = onLoadFailure
        }

        @objc func handlePullRefresh(_ sender: UIRefreshControl) {
            webView?.reload()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                sender.endRefreshing()
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            onLoadSuccess()
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let nsErr = error as NSError
            if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled { return }
            onLoadFailure(error.localizedDescription)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let destination = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if TelosURLPolicy.sameOrigin(destination, originURL) {
                decisionHandler(.allow)
                return
            }
            if let scheme = destination.scheme?.lowercased(), scheme == "http" || scheme == "https" {
                UIApplication.shared.open(destination)
            }
            decisionHandler(.cancel)
        }
    }
}

struct QRScannerSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onCode: (String) -> Void

    var body: some View {
        NavigationStack {
            QRScannerRepresentable(onCode: onCode)
                .ignoresSafeArea()
                .overlay(alignment: .bottom) {
                    Text("对准电脑端「设置 → 移动端」生成的配对二维码")
                        .font(.footnote)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(.ultraThinMaterial, in: Capsule())
                        .padding(.bottom, 36)
                }
                .navigationTitle("扫码配对")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("取消") { dismiss() }
                    }
                }
        }
    }
}

struct QRScannerRepresentable: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerVC {
        let vc = ScannerVC()
        vc.onCode = onCode
        return vc
    }

    func updateUIViewController(_ uiViewController: ScannerVC, context: Context) {}

    final class ScannerVC: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var onCode: ((String) -> Void)?
        private let session = AVCaptureSession()
        private var preview: AVCaptureVideoPreviewLayer?
        private var reported = false

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input) else { return }
            session.addInput(input)
            let output = AVCaptureMetadataOutput()
            if session.canAddOutput(output) {
                session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: .main)
                output.metadataObjectTypes = [.qr]
            }
            let layer = AVCaptureVideoPreviewLayer(session: session)
            layer.videoGravity = .resizeAspectFill
            layer.frame = view.layer.bounds
            view.layer.addSublayer(layer)
            preview = layer
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.session.startRunning()
            }
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            preview?.frame = view.bounds
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            if session.isRunning {
                session.stopRunning()
            }
        }

        func metadataOutput(_ output: AVCaptureMetadataOutput,
                            didOutput metadataObjects: [AVMetadataObject],
                            from connection: AVCaptureConnection) {
            guard !reported,
                  let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  let str = obj.stringValue,
                  !str.isEmpty else { return }
            reported = true
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            session.stopRunning()
            onCode?(str)
        }
    }
}
