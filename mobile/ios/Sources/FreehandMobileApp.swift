import SwiftUI
import WebKit

@main
struct FreehandMobileApp: App {
    var body: some Scene {
        WindowGroup {
            ConnectView()
        }
    }
}

/// How much of the screen the on-screen keyboard covers, so the web view can step out of its way.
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

    /// The keyboard's frame is in screen coordinates: what it covers below the screen's bottom edge is its height.
    private static func covered(_ frame: CGRect) -> CGFloat {
        guard let window = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .flatMap({ $0.windows })
                .first(where: { $0.isKeyWindow }) else { return 0 }
        return max(0, window.screen.bounds.maxY - frame.minY)
    }
}

struct ConnectView: View {
    /// A tester can hand the address over in the environment: the app then connects to it on its own.
    static let launchURL = ProcessInfo.processInfo.environment["FREEHAND_MOBILE_URL"]
    @State private var address = ConnectView.launchURL ?? "http://127.0.0.1:8765/?token="
    @State private var connectedURL: URL?
    @State private var errorMessage: String?
    @StateObject private var keyboard = KeyboardCover()

    var body: some View {
        NavigationStack {
            Group {
                if let url = connectedURL {
                    FreehandWebView(url: url) {
                        connectedURL = nil
                    }
                    .ignoresSafeArea(edges: .bottom)
                    .padding(.bottom, keyboard.height)
                } else {
                    Form {
                        Section("Connect to Freehand") {
                            TextField("Server URL with access token", text: $address, axis: .vertical)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                .accessibilityIdentifier("serverAddress")
                            Text("Run `freehand web --port 8765` on this Mac, then paste its full URL here. The token stays on this device.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            if let errorMessage {
                                Text(errorMessage)
                                    .foregroundStyle(.red)
                                    .accessibilityIdentifier("connectionError")
                            }
                            Button("Connect") {
                                connect()
                            }
                            .accessibilityIdentifier("connectButton")
                        }
                    }
                }
            }
            .navigationTitle("Freehand")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if connectedURL != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Disconnect") { connectedURL = nil }
                    }
                }
            }
            .task {
                if connectedURL == nil, ConnectView.launchURL != nil { connect() }
            }
        }
    }

    private func connect() {
        guard let components = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              let url = components.url,
              components.scheme == "http",
              ["127.0.0.1", "localhost"].contains(components.host?.lowercased() ?? ""),
              components.path.isEmpty || components.path == "/",
              components.queryItems?.contains(where: { $0.name == "token" && !($0.value ?? "").isEmpty }) == true,
              components.user == nil,
              components.password == nil else {
            errorMessage = "Enter the full local Freehand URL, including its access token."
            return
        }
        errorMessage = nil
        connectedURL = url
    }
}

struct FreehandWebView: UIViewRepresentable {
    let url: URL
    let disconnect: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(disconnect: disconnect)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        // the page lays itself out: the web view adds no insets of its own, and the keyboard is dragged away
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.keyboardDismissMode = .interactive
        view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        private let disconnect: () -> Void

        init(disconnect: @escaping () -> Void) {
            self.disconnect = disconnect
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let destination = navigationAction.request.url,
                  ["127.0.0.1", "localhost"].contains(destination.host?.lowercased() ?? ""),
                  destination.scheme == "http" else {
                decisionHandler(.cancel)
                disconnect()
                return
            }
            decisionHandler(.allow)
        }
    }
}
