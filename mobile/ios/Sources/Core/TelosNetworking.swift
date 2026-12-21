import Foundation
import Network
import Security

// MARK: - Keychain Session Grant Storage

enum TelosKeychain {
    private static let service = Bundle.main.bundleIdentifier ?? "ai.telos.mobile"
    private static let account = "telos_session_grant"

    static func saveSessionGrant(_ value: String) {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        guard !value.isEmpty else { return }
        var attrs = query
        attrs[kSecValueData as String] = data
        attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(attrs as CFDictionary, nil)
    }

    static func loadSessionGrant() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

// MARK: - Instant Cold-Launch Disk Cache

struct CachedSnapshot: Codable {
    var state: WireState
    var meta: DaemonMeta?
    var activeSessionId: String?
    var savedAt: Double
}

enum TelosDiskCache {
    private static var cacheFileURL: URL? {
        guard let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        let folder = dir.appendingPathComponent("TelosNativeCache", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent("wire_snapshot_v1.json")
    }

    static func load() -> CachedSnapshot? {
        guard let url = cacheFileURL,
              let data = try? Data(contentsOf: url) else {
            return nil
        }
        return try? JSONDecoder().decode(CachedSnapshot.self, from: data)
    }

    static func save(_ snapshot: CachedSnapshot) {
        guard let url = cacheFileURL,
              let data = try? JSONEncoder().encode(snapshot) else {
            return
        }
        try? data.write(to: url, options: .atomic)
    }

    static func clear() {
        guard let url = cacheFileURL else { return }
        try? FileManager.default.removeItem(at: url)
    }
}

// MARK: - URL Policy & Multi-Route Priority Resolver

enum TelosURLPolicy {
    static let nativeUserAgent = "TelosMobile/2.0 (iPhone; iOS; Native SwiftUI)"

    #if targetEnvironment(simulator)
    static let defaultAddress = "http://localhost:8787"
    #else
    static let defaultAddress: String = {
        if let preset = Bundle.main.object(forInfoDictionaryKey: "TelosDefaultServerURL") as? String,
           !preset.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return preset
        }
        return "http://localhost:8787"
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

    static func cleanOriginString(_ url: URL) -> String {
        guard var comp = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return url.absoluteString
        }
        comp.path = ""
        comp.query = nil
        comp.fragment = nil
        return (comp.url?.absoluteString ?? url.absoluteString).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    static func websocketURL(fromOrigin originString: String) -> URL? {
        guard let base = parse(originString),
              var comp = URLComponents(url: base, resolvingAgainstBaseURL: false) else {
            return nil
        }
        let lower = comp.scheme?.lowercased() ?? "http"
        comp.scheme = (lower == "https" || lower == "wss") ? "wss" : "ws"
        comp.path = "/ws"
        comp.query = nil
        comp.fragment = nil
        return comp.url
    }

    static func classifyOrigin(_ url: URL) -> (kind: String, priority: Int, label: String) {
        let host = (url.host ?? "").lowercased()
        let scheme = (url.scheme ?? "").lowercased()
        let octets = host.split(separator: ".").compactMap { Int($0) }
        if octets.count == 4, octets[0] == 100, (64...127).contains(octets[1]) {
            return ("tailscale", 20, "Tailscale (\(host))")
        }
        if host.hasSuffix(".ts.net") {
            return ("tailscale", 22, "Tailscale (\(host))")
        }
        if scheme == "http" || host == "localhost" || host.hasSuffix(".local") || isPrivateIPv4(octets) {
            return ("lan", host.hasSuffix(".local") ? 15 : 10, "局域网 (\(host))")
        }
        if host.contains(".relay.") {
            return ("relay", 40, "远程中继 (\(host))")
        }
        return ("public", 30, "公网隧道 (\(host))")
    }

    private static func isPrivateIPv4(_ octets: [Int]) -> Bool {
        guard octets.count == 4 else { return false }
        if octets[0] == 127 || octets[0] == 10 { return true }
        if octets[0] == 192 && octets[1] == 168 { return true }
        if octets[0] == 172 && (16...31).contains(octets[1]) { return true }
        return false
    }

    static func isLocalOrLANHost(_ host: String) -> Bool {
        if host == "localhost" || host == "::1" || host.hasSuffix(".local") || host.hasSuffix(".ts.net") {
            return true
        }
        let octets = host.split(separator: ".").compactMap { Int($0) }
        guard octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) else { return false }
        if octets[0] == 127 || octets[0] == 10 || octets[0] == 100 { return true }
        if octets[0] == 192 && octets[1] == 168 { return true }
        if octets[0] == 172 && (16...31).contains(octets[1]) { return true }
        return false
    }

    static func decodeBase64UrlOrigins(_ encoded: String) -> [String] {
        var b64 = encoded.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem > 0 {
            b64 += String(repeating: "=", count: 4 - rem)
        }
        guard let data = Data(base64Encoded: b64),
              let arr = try? JSONDecoder().decode([String].self, from: data) else {
            return []
        }
        return arr
    }
}

enum TelosRouteResolver {
    /// 按严格优先级自动探测：1. 局域网 (LAN) -> 2. Tailscale -> 3. 公网隧道 (Public) -> 4. 中继 (Relay)
    static func selectBestRoute(routes: [TelosRoute], expectedNodeId: String?) async -> TelosRoute? {
        guard !routes.isEmpty else { return nil }
        let ordered = routes.sorted { ($0.tierRank, $0.priority) < ($1.tierRank, $1.priority) }

        let tiers: [(rank: Int, timeout: TimeInterval)] = [
            (0, 0.45),  // 0. 本机回环 (Simulator / localhost)
            (1, 0.60),  // 1. 局域网直连 (~1-30ms)
            (2, 1.05),  // 2. Tailscale 组网 (~15-80ms)
            (3, 2.60),  // 3. 公网 HTTPS 隧道优先
            (4, 3.40),  // 4. Telos Relay 中继服务器（热备兜底）
        ]

        for tier in tiers {
            let groupRoutes = ordered.filter { $0.tierRank == tier.rank }
            if groupRoutes.isEmpty { continue }
            if let winner = await raceGroup(groupRoutes, expectedNodeId: expectedNodeId, timeout: tier.timeout) {
                return winner
            }
        }
        return nil
    }

    private static func raceGroup(
        _ candidates: [TelosRoute],
        expectedNodeId: String?,
        timeout: TimeInterval
    ) async -> TelosRoute? {
        await withTaskGroup(of: TelosRoute?.self) { group in
            for route in candidates {
                group.addTask {
                    let ok = await probeHealth(originString: route.url, expectedNodeId: expectedNodeId, timeout: timeout)
                    return ok ? route : nil
                }
            }
            for await result in group {
                if let hit = result {
                    group.cancelAll()
                    return hit
                }
            }
            return nil
        }
    }

    static func probeHealth(originString: String, expectedNodeId: String?, timeout: TimeInterval) async -> Bool {
        guard let base = TelosURLPolicy.parse(originString),
              let healthURL = URL(string: TelosURLPolicy.cleanOriginString(base) + "/api/health") else {
            return false
        }
        var req = URLRequest(url: healthURL)
        req.timeoutInterval = timeout
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.setValue(TelosURLPolicy.nativeUserAgent, forHTTPHeaderField: "User-Agent")
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return false }
            let decoded = try JSONDecoder().decode(HealthProbeResponse.self, from: data)
            guard decoded.ok == true else { return false }
            if let expected = expectedNodeId, !expected.isEmpty,
               let actual = decoded.nodeId, !actual.isEmpty,
               expected != actual {
                return false
            }
            return true
        } catch {
            return false
        }
    }

    static func exchangePairCode(
        code: String,
        candidateOrigins: [String]
    ) async -> (winnerOrigin: String, payload: PairExchangeResponse)? {
        let parsedRoutes: [TelosRoute] = candidateOrigins.compactMap { raw in
            guard let u = TelosURLPolicy.parse(raw) else { return nil }
            let clean = TelosURLPolicy.cleanOriginString(u)
            let meta = TelosURLPolicy.classifyOrigin(u)
            return TelosRoute(kind: meta.kind, label: meta.label, url: clean, priority: meta.priority)
        }.sorted { ($0.tierRank, $0.priority) < ($1.tierRank, $1.priority) }

        if let best = await selectBestRoute(routes: parsedRoutes, expectedNodeId: nil),
           let exchanged = await postPairExchange(originString: best.url, code: code) {
            return (best.url, exchanged)
        }

        for item in parsedRoutes {
            if let exchanged = await postPairExchange(originString: item.url, code: code) {
                return (item.url, exchanged)
            }
        }
        return nil
    }

    private static func postPairExchange(originString: String, code: String) async -> PairExchangeResponse? {
        guard let url = URL(string: originString + "/api/auth/pair-exchange") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 4.5
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(TelosURLPolicy.nativeUserAgent, forHTTPHeaderField: "User-Agent")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["code": code])
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else { return nil }
            let decoded = try JSONDecoder().decode(PairExchangeResponse.self, from: data)
            return decoded.ok == true ? decoded : nil
        } catch {
            return nil
        }
    }
}

// MARK: - Network Change Monitor

final class NetworkWatchdog: @unchecked Sendable {
    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "ai.telos.mobile.netwatch")
    private var debounceWork: DispatchWorkItem?
    var onNetworkChanged: (@Sendable () -> Void)?

    func start() {
        monitor.pathUpdateHandler = { [weak self] _ in
            DispatchQueue.main.async {
                self?.debounceWork?.cancel()
                let cb = self?.onNetworkChanged
                let item = DispatchWorkItem {
                    cb?()
                }
                self?.debounceWork = item
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.8, execute: item)
            }
        }
        monitor.start(queue: queue)
    }

    func stop() {
        monitor.cancel()
    }

    deinit {
        monitor.cancel()
    }
}

// MARK: - Authenticated REST API Client

enum TelosAPIError: LocalizedError {
    case invalidURL
    case unauthorized(revoked: Bool, message: String)
    case serverError(status: Int, message: String)

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "无效的服务端地址"
        case .unauthorized(_, let message):
            return message
        case .serverError(_, let message):
            return message
        }
    }
}

private struct ServerErrorBody: Decodable {
    let error: String?
    let code: String?
}

struct TelosAPIClient: Sendable {
    let origin: String

    private static let urlSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 25
        cfg.timeoutIntervalForResource = 90
        cfg.httpShouldSetCookies = false
        return URLSession(configuration: cfg)
    }()

    private func buildRequest(
        path: String,
        method: String = "GET",
        bodyData: Data? = nil,
        timeout: TimeInterval = 25
    ) throws -> URLRequest {
        guard let url = URL(string: origin + path) else {
            throw TelosAPIError.invalidURL
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.setValue(TelosURLPolicy.nativeUserAgent, forHTTPHeaderField: "User-Agent")
        if let grant = TelosKeychain.loadSessionGrant(), !grant.isEmpty {
            let encoded = grant.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? grant
            req.setValue("telos_session=\(encoded)", forHTTPHeaderField: "Cookie")
        }
        if let bodyData {
            req.httpBody = bodyData
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return req
    }

    static func makeWebSocketRequest(origin: String) -> URLRequest? {
        guard let wsURL = TelosURLPolicy.websocketURL(fromOrigin: origin) else { return nil }
        var req = URLRequest(url: wsURL)
        req.timeoutInterval = 15
        req.setValue(TelosURLPolicy.nativeUserAgent, forHTTPHeaderField: "User-Agent")
        if let grant = TelosKeychain.loadSessionGrant(), !grant.isEmpty {
            let encoded = grant.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? grant
            req.setValue("telos_session=\(encoded)", forHTTPHeaderField: "Cookie")
        }
        return req
    }

    func requestRaw(
        path: String,
        method: String = "GET",
        bodyData: Data? = nil,
        timeout: TimeInterval = 25
    ) async throws -> (Data, HTTPURLResponse) {
        let req = try buildRequest(path: path, method: method, bodyData: bodyData, timeout: timeout)
        let (data, resp) = try await Self.urlSession.data(for: req)
        guard let http = resp as? HTTPURLResponse else {
            throw TelosAPIError.serverError(status: 0, message: "无效的网络响应")
        }

        // Capture refreshed telos_session cookie if issued (e.g. /api/auth/login or password update)
        if let setCookie = http.value(forHTTPHeaderField: "Set-Cookie"),
           let extracted = Self.extractSessionCookie(from: setCookie) {
            TelosKeychain.saveSessionGrant(extracted)
        }

        if http.statusCode == 401 {
            let errBody = try? JSONDecoder().decode(ServerErrorBody.self, from: data)
            let revoked = errBody?.code == "device_revoked"
            throw TelosAPIError.unauthorized(
                revoked: revoked,
                message: errBody?.error ?? "需要访问口令验证或重新扫码配对"
            )
        }

        if !(200...299).contains(http.statusCode) {
            let errBody = try? JSONDecoder().decode(ServerErrorBody.self, from: data)
            let fallback = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
            throw TelosAPIError.serverError(
                status: http.statusCode,
                message: errBody?.error ?? (fallback?.isEmpty == false ? fallback! : "请求失败 (HTTP \(http.statusCode))")
            )
        }
        return (data, http)
    }

    func request<T: Decodable>(
        path: String,
        method: String = "GET",
        body: (any Encodable)? = nil,
        timeout: TimeInterval = 25
    ) async throws -> T {
        let bodyData: Data?
        if let body {
            bodyData = try JSONEncoder().encode(AnyEncodable(body))
        } else {
            bodyData = nil
        }
        let (data, _) = try await requestRaw(path: path, method: method, bodyData: bodyData, timeout: timeout)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func requestVoid(
        path: String,
        method: String,
        body: (any Encodable)? = nil,
        timeout: TimeInterval = 25
    ) async throws {
        let bodyData: Data?
        if let body {
            bodyData = try JSONEncoder().encode(AnyEncodable(body))
        } else {
            bodyData = nil
        }
        _ = try await requestRaw(path: path, method: method, bodyData: bodyData, timeout: timeout)
    }

    func attachmentURL(for att: TelosAttachment) -> URL? {
        if att.url.hasPrefix("http://") || att.url.hasPrefix("https://") {
            return URL(string: att.url)
        }
        let rel = att.url.hasPrefix("/") ? att.url : "/\(att.url)"
        return URL(string: origin + rel)
    }

    func fetchAuthorizedData(pathOrURL: String, timeout: TimeInterval = 15) async throws -> Data {
        if pathOrURL.hasPrefix("http://") || pathOrURL.hasPrefix("https://"),
           let fullURL = URL(string: pathOrURL) {
            var req = URLRequest(url: fullURL)
            req.timeoutInterval = timeout
            req.setValue(TelosURLPolicy.nativeUserAgent, forHTTPHeaderField: "User-Agent")
            if let grant = TelosKeychain.loadSessionGrant(), !grant.isEmpty {
                let encoded = grant.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? grant
                req.setValue("telos_session=\(encoded)", forHTTPHeaderField: "Cookie")
            }
            let (data, _) = try await Self.urlSession.data(for: req)
            return data
        }
        let rel = pathOrURL.hasPrefix("/") ? pathOrURL : "/\(pathOrURL)"
        let (data, _) = try await requestRaw(path: rel, method: "GET", timeout: timeout)
        return data
    }

    private static func extractSessionCookie(from header: String) -> String? {
        for segment in header.components(separatedBy: ";") {
            let trimmed = segment.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("telos_session=") {
                let raw = String(trimmed.dropFirst("telos_session=".count))
                let decoded = raw.removingPercentEncoding ?? raw
                return decoded.isEmpty ? nil : decoded
            }
        }
        return nil
    }
}

private struct AnyEncodable: Encodable {
    private let encodeFn: (Encoder) throws -> Void
    init(_ wrapped: any Encodable) {
        self.encodeFn = wrapped.encode(to:)
    }
    func encode(to encoder: Encoder) throws {
        try encodeFn(encoder)
    }
}
