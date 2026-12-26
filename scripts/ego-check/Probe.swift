import SwiftUI
import UIKit

// A separate simulator app. It cannot pair with or access a Telos installation.
@main struct Probe: App {
    @State private var frame: UIImage?
    @State private var status = "Connecting"
    var body: some Scene {
        WindowGroup {
            VStack {
                Text(status)
                if let frame { Image(uiImage: frame).resizable().scaledToFit() }
            }.task {
                do { try await check() }
                catch { status = "Failed"; print("PROBE FAIL", error); exit(1) }
            }
        }
    }

    @MainActor func check() async throws {
        guard let base = ProcessInfo.processInfo.environment["PROBE_BASE"],
              base.hasPrefix("http://127.0.0.1:") else { throw URLError(.badURL) }
        let session = URLSession(configuration: .ephemeral)
        func request(_ path: String, _ body: [String:Any]? = nil, code: Int = 200) async throws -> Data {
            let task = ProcessInfo.processInfo.environment["PROBE_TASK"]
            let query = path == "/frame" ? task.map { "?taskId=" + $0 } ?? "" : ""
            var req = URLRequest(url: URL(string: base + path + query)!, timeoutInterval: 12)
            if var body {
                if let task { body["taskId"] = task }
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = try JSONSerialization.data(withJSONObject: body)
            }
            let (data, response) = try await session.data(for: req)
            guard (response as? HTTPURLResponse)?.statusCode == code else {
                print("unexpected response", path, (response as? HTTPURLResponse)?.statusCode ?? 0)
                throw URLError(.badServerResponse)
            }
            return data
        }
        func image() async throws -> Data {
            let bytes = try await request("/frame")
            guard let img = UIImage(data: bytes), img.size.width > 100,
                  img.size.height > 100, let ready = img.preparingForDisplay() else {
                throw URLError(.cannotDecodeContentData)
            }
            frame = ready
            print("JPEG", bytes.count, img.size)
            try await Task.sleep(for: .milliseconds(250))
            return bytes
        }
        status = "Watching"
        let first = try await image()
        _ = try await request("/action", ["action":"takeover"])
        status = "Remote control"
        _ = try await request("/action", ["action":"click", "xRatio":0.25, "yRatio":0.25])
        _ = try await request("/action", ["action":"type", "text":"远程输入测试"])
        _ = try await request("/action", ["action":"key", "key":"Enter"])
        _ = try await request("/action", ["action":"scroll", "deltaY":360])
        let second = try await image()
        guard first != second else { throw URLError(.cannotParseResponse) }
        _ = try await request("/action", ["action":"handback"])
        _ = try await request("/action", ["action":"scroll", "deltaY":50], code:ProcessInfo.processInfo.environment["PROBE_TASK"] == nil ? 409 : 400)
        status = "Agent resumed"
        print("PROBE PASS")
        exit(0)
    }
}
