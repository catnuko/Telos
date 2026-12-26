import SwiftUI

private enum BrowserChoice: String, Hashable {
    case moli, ego, off

    init(profile: String) {
        self = profile.isEmpty ? .off : (profile == "@moli" ? .moli : .ego)
    }
}

private struct BrowserDraft: Codable, Equatable {
    var profile = "@moli"
    var autoStart = true
    var idleMinutes = 3
    var quality = 65

    var choice: BrowserChoice { BrowserChoice(profile: profile) }
}

private struct BrowserCheck: Decodable {
    struct Profile: Decodable, Identifiable {
        let id: String
        let name: String
    }
    let engine: String?
    let supportsDraftTest: Bool?
    let supported: Bool?
    let available: Bool
    let version: String
    let running: Bool
    let profiles: [Profile]
    let prefs: BrowserDraft
}

struct EgoBrowserSettings: View {
    @Bindable var store: TelosStore
    private enum Action { case load, test, save }
    @State private var action: Action?
    @State private var saved: BrowserCheck?
    @State private var draft = BrowserDraft()
    @State private var lastEgoProfile = "@default"
    @State private var profiles: [BrowserCheck.Profile] = []
    @State private var checks: [BrowserChoice: BrowserCheck] = [:]
    @State private var notice = ""

    private var selection: Binding<BrowserChoice> {
        Binding(get: { draft.choice }, set: { choice in
            if draft.choice == .ego { lastEgoProfile = draft.profile }
            switch choice {
            case .moli: draft.profile = "@moli"
            case .ego: draft.profile = lastEgoProfile
            case .off: draft.profile = ""
            }
            notice = ""
        })
    }

    var body: some View {
        Form {
            if !store.isPaired {
                Text("连接电脑后可设置浏览器。")
            } else if let saved {
                Section {
                    Picker("浏览器", selection: selection) {
                        if saved.engine != nil { Text("内置浏览器").tag(BrowserChoice.moli) }
                        Text("Ego Lite").tag(BrowserChoice.ego)
                        Text("停用").tag(BrowserChoice.off)
                    }
                    .pickerStyle(.segmented)
                } header: {
                    Text("浏览器配置")
                } footer: {
                    switch draft.choice {
                    case .moli: Text("Moli 为助手单独保存登录状态。需要登录时，可在实时浏览器中接管。")
                    case .ego: Text("助手可使用所选个人资料的登录状态。网页内容可能发送给模型。")
                    case .off: Text("保存后，助手将无法打开或操作浏览器。")
                    }
                }
                if draft.choice != .off {
                    browserDetails(saved)
                    Section("运行与画质") {
                        Stepper("闲置回收 \(draft.idleMinutes) 分钟", value: $draft.idleMinutes, in: 1...120)
                        Text("实时画质上限 \(draft.quality)")
                        Slider(value: Binding(get: { Double(draft.quality) }, set: { draft.quality = Int($0) }), in: 30...90, step: 5)
                    }
                }
                Section {
                    Button(action == .save ? "正在保存…" : "保存浏览器设置") {
                        Task { await request(.save) }
                    }.disabled(saved.prefs == draft)
                } footer: {
                    if saved.prefs != draft { Text("更改尚未保存。检测不会更改当前配置。") }
                }
            } else if action == .load {
                ProgressView("正在读取浏览器配置…")
            } else {
                Button("重新加载") { Task { await request(.load) } }
            }
            if !notice.isEmpty { Text(notice).font(.footnote).foregroundStyle(.secondary) }
        }
        .disabled(action != nil)
        .navigationTitle("浏览器")
        .task(id: store.isPaired) {
            if store.isPaired && saved == nil { await request(.load) }
        }
        .onChange(of: draft) { _, _ in notice = "" }
    }

    private func browserDetails(_ saved: BrowserCheck) -> some View {
        let ego = draft.choice == .ego
        let status = checks[draft.choice]
        let canTest = saved.supportsDraftTest == true || saved.prefs == draft
        return Section(ego ? "Ego Lite" : "内置浏览器 · Moli") {
            if ego {
                Picker("个人资料", selection: $draft.profile) {
                    Text("跟随 Ego Lite 默认设置").tag("@default")
                    if draft.profile != "@default" && !profiles.contains(where: { $0.id == draft.profile }) {
                        Text(draft.profile).tag(draft.profile)
                    }
                    ForEach(profiles) { p in Text(p.name).tag(p.id) }
                }
                Toggle("按需启动 Ego Lite", isOn: $draft.autoStart)
            }
            if let status {
                LabeledContent("状态", value: stateLabel(status))
                if !status.version.isEmpty { LabeledContent("版本", value: status.version) }
            }
            if canTest {
                Button(action == .test ? "正在检测…" : (ego ? "检测连接并刷新个人资料" : "检测连接")) {
                    Task { await request(.test) }
                }
            } else {
                Text("当前电脑端需要先保存才能检测。").font(.footnote).foregroundStyle(.secondary)
            }
            if ego {
                Link("安装与首次配置", destination: URL(string: "https://www.egolite.ai/document/zh/docs/product-introduce")!)
            }
        }
    }

    private func stateLabel(_ status: BrowserCheck) -> String {
        if status.supported == false { return "当前电脑暂不支持" }
        if !status.available { return "未检测到" }
        return status.running ? "运行中" : "已就绪，未运行"
    }

    @MainActor
    private func request(_ mode: Action) async {
        guard action == nil, let api = store.api else { return }
        action = mode
        notice = ""
        defer { action = nil }
        let path = "/api/settings/browser"
        let submitted = draft
        do {
            let next: BrowserCheck
            switch mode {
            case .load:
                guard saved == nil else { return }
                next = try await api.request(path: path)
                saved = next
                draft = next.prefs
                if draft.choice == .ego { lastEgoProfile = draft.profile }
                checks[draft.choice] = next
            case .test:
                if saved?.supportsDraftTest == true {
                    next = try await api.request(path: path + "/test", method: "POST", body: submitted)
                } else {
                    guard submitted == saved?.prefs else { return }
                    next = try await api.request(path: path + "/test", method: "POST")
                }
                guard submitted.choice == next.prefs.choice else {
                    notice = "电脑返回了其他浏览器的状态，请重新检测。"
                    return
                }
                checks[submitted.choice] = next
                if submitted.choice == .ego { profiles = next.profiles }
                notice = "连接成功"
            case .save:
                next = try await api.request(path: path, method: "POST", body: submitted)
                saved = next
                checks[next.prefs.choice] = next
                notice = "已保存"
                await store.refreshSettings()
            }
        } catch {
            if mode == .test { checks[submitted.choice] = nil }
            notice = error.localizedDescription
        }
    }
}

