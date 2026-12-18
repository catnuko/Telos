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
    static let defaultAddress = "http://localhost:8787"

    static func parse(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let components = URLComponents(string: trimmed),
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

    static func isLocalOrLANHost(_ host: String) -> Bool {
        if host == "localhost" || host == "::1" || host.hasSuffix(".local") {
            return true
        }
        let octets = host.split(separator: ".").compactMap { Int($0) }
        guard octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) else { return false }
        if octets[0] == 127 || octets[0] == 10 { return true }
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
    @State private var address = ConnectView.launchURL ?? TelosURLPolicy.defaultAddress
    @State private var connectedURL: URL?
    @State private var reloadToken = UUID()
    @State private var errorMessage: String?
    @StateObject private var keyboard = KeyboardCover()

    var body: some View {
        NavigationStack {
            Group {
                if let url = connectedURL {
                    TelosWebView(url: url, reloadToken: reloadToken)
                        .ignoresSafeArea(edges: .bottom)
                        .padding(.bottom, keyboard.height)
                } else {
                    Form {
                        Section("连接到 Telos") {
                            TextField("Telos 服务地址", text: $address, axis: .vertical)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                .accessibilityIdentifier("serverAddress")
                            Text("在本机启动 Telos 桌面端或 `pnpm start`（默认 8787 端口）。支持本机模拟器、局域网（需 daemon 监听 0.0.0.0）或自托管 HTTPS 域名。")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            if let errorMessage {
                                Text(errorMessage)
                                    .foregroundStyle(.red)
                                    .accessibilityIdentifier("connectionError")
                            }
                            Button("连接") {
                                connect()
                            }
                            .buttonStyle(.borderedProminent)
                            .accessibilityIdentifier("connectButton")
                        }
                        Section("快捷填写") {
                            Button("本机模拟器 (localhost:8787)") {
                                address = TelosURLPolicy.defaultAddress
                                errorMessage = nil
                            }
                        }
                    }
                }
            }
            .navigationTitle(connectedURL == nil ? "Telos" : (connectedURL?.host ?? "Telos"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if connectedURL != nil {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button {
                            reloadToken = UUID()
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }
                        .accessibilityLabel("刷新")
                        Button("切换") {
                            connectedURL = nil
                        }
                    }
                }
            }
            .task {
                if ConnectView.launchURL == nil {
                    address = savedAddress
                }
                if connectedURL == nil, ConnectView.launchURL != nil {
                    connect()
                }
            }
        }
    }

    private func connect() {
        guard let url = TelosURLPolicy.parse(address) else {
            errorMessage = "请输入本机 / 局域网 HTTP 地址（如 http://localhost:8787）或自托管 HTTPS 地址。"
            return
        }
        errorMessage = nil
        savedAddress = url.absoluteString
        connectedURL = url
    }
}

struct TelosWebView: UIViewRepresentable {
    let url: URL
    let reloadToken: UUID

    func makeCoordinator() -> Coordinator {
        Coordinator(originURL: url)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = true
        view.isOpaque = false
        view.backgroundColor = UIColor(red: 11 / 255, green: 14 / 255, blue: 19 / 255, alpha: 1)
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.keyboardDismissMode = .interactive
        context.coordinator.lastReloadToken = reloadToken
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if context.coordinator.lastReloadToken != reloadToken {
            context.coordinator.lastReloadToken = reloadToken
            view.reload()
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        private let originURL: URL
        var lastReloadToken: UUID?

        init(originURL: URL) {
            self.originURL = originURL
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
