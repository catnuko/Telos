import SwiftUI
import UIKit
import WebKit

// MARK: - Sandboxed Local Scheme Handler (telos-space://<spaceId>/index.html)

private final class TelosSpaceSchemeHandler: NSObject, WKURLSchemeHandler {
    private static let strictCSPMeta = """
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' telos-space: data: blob:; script-src 'self' 'unsafe-inline' telos-space:; style-src 'self' 'unsafe-inline' telos-space:; img-src 'self' telos-space: data: blob:; font-src 'self' telos-space: data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none';">
    """

    private static let designTokensStyle = """
    <style id="telos-design-tokens">
    :root {
      color-scheme: light dark;
      --telos-bg: #f4f6fa;
      --telos-surface: #ffffff;
      --telos-surface-2: #eef2f7;
      --telos-border: rgba(15, 23, 42, 0.09);
      --telos-text: #0f172a;
      --telos-muted: #64748b;
      --telos-accent: #2563eb;
      --telos-accent-soft: rgba(37, 99, 235, 0.14);
      --telos-green: #16a34a;
      --telos-orange: #ea580c;
      --telos-red: #dc2626;
      --telos-radius: 16px;
      --telos-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --telos-bg: #0b111a;
        --telos-surface: #141d2b;
        --telos-surface-2: #1c283b;
        --telos-border: rgba(148, 163, 184, 0.16);
        --telos-text: #f1f5f9;
        --telos-muted: #94a3b8;
        --telos-accent: #60a5fa;
        --telos-accent-soft: rgba(96, 165, 250, 0.18);
        --telos-green: #4ade80;
        --telos-orange: #fb923c;
        --telos-red: #f87171;
      }
    }
    *, *::before, *::after { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--telos-bg);
      color: var(--telos-text);
      font-family: var(--telos-font);
      -webkit-font-smoothing: antialiased;
      min-height: 100%;
    }
    body {
      padding-bottom: max(24px, env(safe-area-inset-bottom));
    }
    </style>
    """

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url,
              let spaceId = url.host,
              !spaceId.isEmpty else {
            urlSchemeTask.didFailWithError(NSError(domain: "TelosSpace", code: 400))
            return
        }

        let bundle = SpaceLocalStorage.readBundle(id: spaceId)
        let rawHtml = bundle?.html ?? """
        <!doctype html><html><body><div style="padding:32px;text-align:center;color:var(--telos-muted);">正在加载空间内容…</div></body></html>
        """
        let injectedHtml = Self.injectHeadBoilerplate(into: rawHtml)
        let data = Data(injectedHtml.utf8)

        let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store",
                "Content-Length": "\(data.count)"
            ]
        )!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}

    private static func injectHeadBoilerplate(into html: String) -> String {
        let viewport = html.localizedCaseInsensitiveContains("name=\"viewport\"") || html.localizedCaseInsensitiveContains("name='viewport'")
            ? ""
            : "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover\">"
        let headSnippet = "\(viewport)\n\(strictCSPMeta)\n\(designTokensStyle)\n"

        if let range = html.range(of: "<head>", options: .caseInsensitive) {
            var copy = html
            copy.insert(contentsOf: "\n" + headSnippet, at: range.upperBound)
            return copy
        }
        if let range = html.range(of: "<html", options: .caseInsensitive),
           let closeBracket = html[range.lowerBound...].firstIndex(of: ">") {
            var copy = html
            copy.insert(contentsOf: "\n<head>\n\(headSnippet)</head>\n", at: html.index(after: closeBracket))
            return copy
        }
        return "<!doctype html><html><head>\(headSnippet)</head><body>\(html)</body></html>"
    }
}

// MARK: - Sandboxed WKWebView Representable with window.telos Bridge

private struct SandboxedSpaceWebView: UIViewRepresentable {
    let space: TelosSpaceSummary
    let versionToken: Int
    let dataRevision: Int
    @Bindable var store: TelosStore
    let onOpenChatFromSpace: (String, Bool) -> Void

    static let bridgeHandlerName = "telosBridge"

    private static func bridgeScript(for space: TelosSpaceSummary, isPaired: Bool) -> String {
        let metaObj: [String: Any] = [
            "id": space.id,
            "name": space.name,
            "version": space.version,
            "updatedAt": space.updatedAt,
            "dataUpdatedAt": space.dataUpdatedAt,
            "autoRefreshCron": space.autoRefreshCron ?? NSNull(),
            "isPaired": isPaired
        ]
        let metaJson = (try? String(data: JSONSerialization.data(withJSONObject: metaObj), encoding: .utf8)) ?? "{}"
        return """
        (function() {
          if (window.telos && window.telos.__installed) return;
          var pending = {};
          var seq = 1;
          function invoke(method, params) {
            return new Promise(function(resolve, reject) {
              var id = 'req_' + (seq++);
              pending[id] = { resolve: resolve, reject: reject };
              try {
                window.webkit.messageHandlers.\(bridgeHandlerName).postMessage({
                  id: id,
                  method: method,
                  params: params || {}
                });
              } catch (err) {
                delete pending[id];
                reject(err);
              }
            });
          }
          window.__telosResolve = function(id, ok, value) {
            var p = pending[id];
            if (!p) return;
            delete pending[id];
            if (ok) p.resolve(value);
            else p.reject(new Error(typeof value === 'string' ? value : 'Bridge error'));
          };
          window.__telosReceiveDataUpdate = function(nextData, nextMeta) {
            if (nextMeta && typeof nextMeta === 'object') {
              window.telos.space = Object.assign({}, window.telos.space, nextMeta);
            }
            window.dispatchEvent(new CustomEvent('telos:dataUpdated', { detail: nextData || {} }));
          };
          window.telos = {
            __installed: true,
            space: \(metaJson),
            getData: function() { return invoke('getData', {}); },
            setData: function(data, opts) {
              var o = opts || {};
              return invoke('setData', {
                data: data || {},
                mode: o.mode === 'replace' || o.replace === true ? 'replace' : 'merge',
                summary: typeof o.summary === 'string' ? o.summary : null,
                badge: typeof o.badge === 'string' ? o.badge : null
              });
            },
            queryContext: function(scope) {
              return invoke('queryContext', { scope: typeof scope === 'string' ? scope : 'all' });
            },
            runAction: function(action, payload) {
              return invoke('runAction', {
                action: typeof action === 'string' && action.trim() ? action.trim() : 'refresh',
                payload: payload && typeof payload === 'object' ? payload : null
              });
            },
            openChat: function(prompt, opts) {
              var o = opts || {};
              return invoke('openChat', {
                prompt: String(prompt || ''),
                autoSend: o.autoSend !== false
              });
            },
            toast: function(text, level) {
              return invoke('toast', { text: String(text || ''), level: typeof level === 'string' ? level : 'info' });
            },
            haptic: function(style) {
              return invoke('haptic', { style: typeof style === 'string' ? style : 'light' });
            }
          };
        })();
        """
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(space: space, store: store, onOpenChat: onOpenChatFromSpace)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(TelosSpaceSchemeHandler(), forURLScheme: "telos-space")
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        let ucc = WKUserContentController()
        let script = WKUserScript(
            source: Self.bridgeScript(for: space, isPaired: store.isPaired),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        ucc.addUserScript(script)
        ucc.add(context.coordinator, name: Self.bridgeHandlerName)
        config.userContentController = ucc

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.contentInsetAdjustmentBehavior = .automatic
        webView.allowsBackForwardNavigationGestures = false

        context.coordinator.webView = webView
        context.coordinator.loadedVersion = versionToken
        context.coordinator.lastDataRevision = dataRevision

        if let url = URL(string: "telos-space://\(space.id)/index.html?v=\(versionToken)") {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.space = space
        context.coordinator.onOpenChat = onOpenChatFromSpace

        if context.coordinator.loadedVersion != versionToken {
            context.coordinator.loadedVersion = versionToken
            context.coordinator.lastDataRevision = dataRevision
            if let url = URL(string: "telos-space://\(space.id)/index.html?v=\(versionToken)") {
                webView.load(URLRequest(url: url))
            }
            return
        }

        if context.coordinator.lastDataRevision != dataRevision {
            context.coordinator.lastDataRevision = dataRevision
            context.coordinator.pushLatestDataToWebView()
        }
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: bridgeHandlerName)
    }

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var space: TelosSpaceSummary
        let store: TelosStore
        var onOpenChat: (String, Bool) -> Void
        weak var webView: WKWebView?
        var loadedVersion: Int = 0
        var lastDataRevision: Int = 0

        init(space: TelosSpaceSummary, store: TelosStore, onOpenChat: @escaping (String, Bool) -> Void) {
            self.space = space
            self.store = store
            self.onOpenChat = onOpenChat
        }

        func pushLatestDataToWebView() {
            guard let webView, let bundle = SpaceLocalStorage.readBundle(id: space.id) else { return }
            let dataJson = (try? String(data: JSONEncoder().encode(bundle.data), encoding: .utf8)) ?? "{}"
            let metaObj: [String: Any] = [
                "id": bundle.space.id,
                "name": bundle.space.name,
                "version": bundle.space.version,
                "updatedAt": bundle.space.updatedAt,
                "dataUpdatedAt": bundle.space.dataUpdatedAt,
                "autoRefreshCron": bundle.space.autoRefreshCron ?? NSNull(),
                "isPaired": store.isPaired
            ]
            let metaJson = (try? String(data: JSONSerialization.data(withJSONObject: metaObj), encoding: .utf8)) ?? "{}"
            let js = "window.__telosReceiveDataUpdate && window.__telosReceiveDataUpdate(\(dataJson), \(metaJson));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if url.scheme == "telos-space" || url.absoluteString == "about:blank" {
                decisionHandler(.allow)
                return
            }
            if navigationAction.navigationType == .linkActivated,
               (url.scheme == "https" || url.scheme == "http") {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == SandboxedSpaceWebView.bridgeHandlerName,
                  let body = message.body as? [String: Any],
                  let reqId = body["id"] as? String,
                  let method = body["method"] as? String else {
                return
            }
            let params = (body["params"] as? [String: Any]) ?? [:]
            Task { @MainActor [weak self] in
                guard let self else { return }
                await self.handleBridgeCall(reqId: reqId, method: method, params: params)
            }
        }

        private func resolveJS(reqId: String, ok: Bool, value: Any) {
            guard let webView else { return }
            let encodedValue: String
            if let data = try? JSONSerialization.data(withJSONObject: [value]),
               let arrStr = String(data: data, encoding: .utf8),
               arrStr.count >= 2 {
                encodedValue = String(arrStr.dropFirst().dropLast())
            } else {
                encodedValue = "null"
            }
            let safeId = reqId.replacingOccurrences(of: "'", with: "")
            let js = "window.__telosResolve && window.__telosResolve('\(safeId)', \(ok ? "true" : "false"), \(encodedValue));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        private func handleBridgeCall(reqId: String, method: String, params: [String: Any]) async {
            switch method {
            case "getData":
                let bundle = SpaceLocalStorage.readBundle(id: space.id)
                if let dataDict = bundle?.data,
                   let raw = try? JSONEncoder().encode(dataDict),
                   let obj = try? JSONSerialization.jsonObject(with: raw) {
                    resolveJS(reqId: reqId, ok: true, value: obj)
                } else {
                    resolveJS(reqId: reqId, ok: true, value: [String: Any]())
                }

            case "setData":
                guard let dict = SpaceLocalStorage.jsonDict(from: params["data"]) else {
                    resolveJS(reqId: reqId, ok: false, value: "data 必须是 JSON 对象")
                    return
                }
                let mode = (params["mode"] as? String) == "replace" ? "replace" : "merge"
                let summary = params["summary"] as? String
                let badge = params["badge"] as? String
                if let updated = await store.updateSpaceData(
                    id: space.id,
                    data: dict,
                    mode: mode,
                    summary: summary,
                    badge: badge
                ),
                   let raw = try? JSONEncoder().encode(updated.data),
                   let obj = try? JSONSerialization.jsonObject(with: raw) {
                    resolveJS(reqId: reqId, ok: true, value: obj)
                } else {
                    resolveJS(reqId: reqId, ok: false, value: "保存空间数据失败")
                }

            case "queryContext":
                let scope = (params["scope"] as? String) ?? "all"
                let ctx = await store.querySanitizedSpaceContext(scope: scope)
                resolveJS(reqId: reqId, ok: true, value: ctx)

            case "runAction":
                let action = ((params["action"] as? String) ?? "refresh").trimmingCharacters(in: .whitespacesAndNewlines)
                let payload = SpaceLocalStorage.jsonDict(from: params["payload"])
                let res = await store.triggerSpaceAction(id: space.id, action: action.isEmpty ? "refresh" : action, payload: payload)
                resolveJS(reqId: reqId, ok: res.ok, value: ["ok": res.ok, "message": res.message])

            case "openChat":
                let prompt = ((params["prompt"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let autoSend = (params["autoSend"] as? Bool) ?? true
                if !prompt.isEmpty {
                    onOpenChat(prompt, autoSend)
                }
                resolveJS(reqId: reqId, ok: true, value: ["ok": true])

            case "toast":
                let text = ((params["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let level = (params["level"] as? String) ?? "info"
                if !text.isEmpty {
                    store.showToast(level: level, text: text)
                }
                resolveJS(reqId: reqId, ok: true, value: ["ok": true])

            case "haptic":
                let style = ((params["style"] as? String) ?? "light").lowercased()
                switch style {
                case "medium":
                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                case "heavy":
                    UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
                case "success":
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                case "warning":
                    UINotificationFeedbackGenerator().notificationOccurred(.warning)
                case "error":
                    UINotificationFeedbackGenerator().notificationOccurred(.error)
                default:
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                }
                resolveJS(reqId: reqId, ok: true, value: ["ok": true])

            default:
                resolveJS(reqId: reqId, ok: false, value: "不支持的 Bridge 方法：\(method)")
            }
        }
    }
}

// MARK: - Full-Screen Space Web Container View

struct SpaceWebContainerView: View {
    let spaceId: String
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss

    @State private var bundle: TelosSpaceBundle?
    @State private var isLoading: Bool = true
    @State private var showSnapshotsSheet: Bool = false
    @State private var confirmDelete: Bool = false

    private var liveSummary: TelosSpaceSummary? {
        store.spacesById[spaceId] ?? bundle?.space
    }

    private var isRefreshing: Bool {
        store.refreshingSpaceIds.contains(spaceId)
    }

    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()

            if let sp = liveSummary, bundle != nil {
                SandboxedSpaceWebView(
                    space: sp,
                    versionToken: sp.version,
                    dataRevision: store.spaceDataRevision,
                    store: store,
                    onOpenChatFromSpace: { prompt, autoSend in
                        dismiss()
                        store.openChatFromSpace(space: sp, prompt: prompt, autoSend: autoSend)
                    }
                )
                .ignoresSafeArea(edges: .bottom)
            } else if isLoading {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("正在加载空间…")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            } else {
                ContentUnavailableView(
                    "空间未找到",
                    systemImage: "square.grid.2x2",
                    description: Text("该空间可能已被移除，或尚未同步到本地。")
                )
            }
        }
        .navigationTitle(liveSummary?.name ?? "空间")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                HStack(spacing: 8) {
                    if isRefreshing {
                        ProgressView()
                            .controlSize(.small)
                    }
                    if let sp = liveSummary {
                        Menu {
                            Button {
                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                Task {
                                    _ = await store.triggerSpaceAction(id: sp.id, action: "refresh")
                                }
                            } label: {
                                Label("立即让助手刷新数据", systemImage: "arrow.clockwise")
                            }

                            Button {
                                dismiss()
                                store.openChatFromSpace(
                                    space: sp,
                                    prompt: "请帮我调整空间「\(sp.name)」（id: \(sp.id)）：",
                                    autoSend: false
                                )
                            } label: {
                                Label("让助手修改这个空间", systemImage: "wand.and.stars")
                            }

                            Button {
                                showSnapshotsSheet = true
                            } label: {
                                Label("历史版本与回滚（v\(sp.version)）", systemImage: "clock.arrow.circlepath")
                            }

                            Divider()

                            Button(role: .destructive) {
                                confirmDelete = true
                            } label: {
                                Label("删除空间", systemImage: "trash")
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle")
                                .font(.body)
                        }
                    }
                }
            }
        }
        .task {
            // Instant offline load first, then quiet network sync if paired
            if let local = SpaceLocalStorage.readBundle(id: spaceId) {
                bundle = local
                isLoading = false
            }
            if let latest = await store.loadSpaceBundle(id: spaceId, preferNetwork: true) {
                bundle = latest
            }
            isLoading = false
        }
        .onChange(of: store.spaceDataRevision) { _, _ in
            if let local = SpaceLocalStorage.readBundle(id: spaceId) {
                bundle = local
            }
        }
        .sheet(isPresented: $showSnapshotsSheet) {
            SpaceSnapshotsSheet(
                spaceId: spaceId,
                currentVersion: liveSummary?.version ?? 1,
                snapshots: bundle?.snapshots ?? [],
                store: store,
                onRestored: { restored in
                    bundle = restored
                }
            )
            .presentationDetents([.medium, .large])
        }
        .alert("确认删除该空间？", isPresented: $confirmDelete) {
            Button("取消", role: .cancel) {}
            Button("删除", role: .destructive) {
                Task {
                    await store.deleteSpace(id: spaceId)
                    dismiss()
                }
            }
        } message: {
            Text("删除后将移除该空间的页面与数据，以及它关联的自动刷新定时任务。")
        }
    }
}

// MARK: - Space Snapshots & Rollback Sheet

private struct SpaceSnapshotsSheet: View {
    let spaceId: String
    let currentVersion: Int
    let snapshots: [TelosSpaceSnapshotMeta]
    @Bindable var store: TelosStore
    let onRestored: (TelosSpaceBundle) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var busyVersion: Int?

    private static let timeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MM/dd HH:mm"
        return f
    }()

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        Label("当前线上版本", systemImage: "checkmark.seal.fill")
                            .foregroundStyle(.blue)
                        Spacer()
                        Text("v\(currentVersion)")
                            .font(.subheadline.monospaced().weight(.semibold))
                    }
                }

                Section("可回滚的历史快照") {
                    if snapshots.isEmpty {
                        Text("每次助手修改此空间页面时会自动保留上一版快照，目前尚无历史备份。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(snapshots) { snap in
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text("版本 v\(snap.version)")
                                        .font(.subheadline.weight(.semibold))
                                    Text(snap.note ?? "更新前自动备份")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    Text(Self.timeFormatter.string(from: Date(timeIntervalSince1970: snap.createdAt / 1000)))
                                        .font(.caption2)
                                        .foregroundStyle(.tertiary)
                                }
                                Spacer()
                                Button {
                                    busyVersion = snap.version
                                    Task {
                                        if let restored = await store.rollbackSpace(id: spaceId, version: snap.version) {
                                            onRestored(restored)
                                            dismiss()
                                        }
                                        busyVersion = nil
                                    }
                                } label: {
                                    if busyVersion == snap.version {
                                        ProgressView().controlSize(.small)
                                    } else {
                                        Text("恢复此版")
                                            .font(.caption.weight(.semibold))
                                    }
                                }
                                .buttonStyle(.bordered)
                                .disabled(busyVersion != nil)
                            }
                            .padding(.vertical, 2)
                        }
                    }
                }
            }
            .navigationTitle("历史版本")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") { dismiss() }
                }
            }
        }
    }
}
