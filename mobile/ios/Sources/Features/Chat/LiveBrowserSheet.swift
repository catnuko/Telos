import SwiftUI
import UIKit

struct LiveBrowserSheet: View {
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss

    @State private var frameImage: UIImage?
    @State private var urlInput: String = ""
    @State private var typeInput: String = ""
    @State private var zoomScale: CGFloat = 1.0

    private var isUserControl: Bool {
        store.liveBrowser?.controlMode == "user"
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                // Address & Navigation Controls (Liquid Glass Cluster)
                TelosGlassCluster(spacing: 8) {
                    HStack(spacing: 8) {
                        Button {
                            Task { await store.performBrowserAction(LiveBrowserActionPayload(action: "back")) }
                        } label: {
                            Image(systemName: "chevron.left")
                        }
                        .telosGlassButtonStyle()

                        Button {
                            Task { await store.performBrowserAction(LiveBrowserActionPayload(action: "reload")) }
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }
                        .telosGlassButtonStyle()

                        TextField("输入网址打开页面…", text: $urlInput)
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
                            Task {
                                await store.performBrowserAction(LiveBrowserActionPayload(action: "open", url: target))
                            }
                        }
                    }
                }
                .padding(.horizontal, 12)

                // Live Viewport Canvas
                GeometryReader { geo in
                    ZStack {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(Color.black.opacity(0.92))

                        if let img = frameImage {
                            Image(uiImage: img)
                                .resizable()
                                .aspectRatio(contentMode: .fit)
                                .scaleEffect(zoomScale)
                                .overlay {
                                    GeometryReader { imgGeo in
                                        Color.clear
                                            .contentShape(Rectangle())
                                            .gesture(
                                                SpatialTapGesture()
                                                    .onEnded { event in
                                                        let w = max(1, imgGeo.size.width)
                                                        let h = max(1, imgGeo.size.height)
                                                        let xr = min(1, max(0, event.location.x / w))
                                                        let yr = min(1, max(0, event.location.y / h))
                                                        UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
                                                        Task {
                                                            if !isUserControl {
                                                                await store.performBrowserAction(LiveBrowserActionPayload(action: "takeover"))
                                                            }
                                                            await store.performBrowserAction(
                                                                LiveBrowserActionPayload(action: "click", xRatio: xr, yRatio: yr)
                                                            )
                                                        }
                                                    }
                                            )
                                    }
                                }
                                .gesture(
                                    MagnificationGesture()
                                        .onChanged { val in
                                            zoomScale = min(3.0, max(1.0, val))
                                        }
                                        .onEnded { _ in
                                            if zoomScale < 1.05 {
                                                withAnimation(.spring()) { zoomScale = 1.0 }
                                            }
                                        }
                                )
                        } else {
                            VStack(spacing: 10) {
                                Image(systemName: "globe.americas.fill")
                                    .font(.system(size: 38))
                                    .foregroundStyle(.white.opacity(0.5))
                                Text(store.liveBrowser?.active == true ? "正在同步实时浏览器画面…" : "电脑端受控浏览器当前未打开页面")
                                    .font(.footnote)
                                    .foregroundStyle(.white.opacity(0.75))
                                Text("在上方输入网址或让助手打开网页即可实时查看与触控接管")
                                    .font(.caption2)
                                    .foregroundStyle(.white.opacity(0.45))
                                    .multilineTextAlignment(.center)
                                    .padding(.horizontal, 24)
                            }
                        }
                    }
                    .frame(width: geo.size.width, height: geo.size.height)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .padding(.horizontal, 12)

                // Remote Input & Scroll Controls
                VStack(spacing: 8) {
                    HStack(spacing: 8) {
                        Button {
                            Task {
                                await store.performBrowserAction(
                                    LiveBrowserActionPayload(action: isUserControl ? "handback" : "takeover")
                                )
                            }
                        } label: {
                            Label(
                                isUserControl ? "交还给助手" : "接管触控操作",
                                systemImage: isUserControl ? "person.wave.2.fill" : "hand.tap.fill"
                            )
                            .font(.footnote.weight(.semibold))
                        }
                        .telosGlassButtonStyle(prominent: true)
                        .tint(isUserControl ? .orange : .accentColor)

                        Spacer()

                        TelosGlassCluster(spacing: 6) {
                            HStack(spacing: 6) {
                                Button {
                                    Task { await store.performBrowserAction(LiveBrowserActionPayload(action: "scroll", deltaY: -360)) }
                                } label: {
                                    Image(systemName: "arrow.up")
                                }
                                .telosGlassButtonStyle()

                                Button {
                                    Task { await store.performBrowserAction(LiveBrowserActionPayload(action: "scroll", deltaY: 360)) }
                                } label: {
                                    Image(systemName: "arrow.down")
                                }
                                .telosGlassButtonStyle()

                                Button(role: .destructive) {
                                    Task {
                                        await store.performBrowserAction(LiveBrowserActionPayload(action: "close"))
                                        frameImage = nil
                                    }
                                } label: {
                                    Image(systemName: "xmark")
                                }
                                .telosGlassButtonStyle()
                            }
                        }
                    }

                    HStack(spacing: 8) {
                        TextField("向网页焦点输入框发送文字（如验证码/搜索词）…", text: $typeInput)
                            .font(.footnote)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                        Button("输入并回车") {
                            let text = typeInput
                            guard !text.isEmpty else { return }
                            typeInput = ""
                            Task {
                                await store.performBrowserAction(
                                    LiveBrowserActionPayload(action: "type", text: text, submit: true)
                                )
                            }
                        }
                        .font(.footnote.weight(.medium))
                        .buttonStyle(.bordered)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
            }
            .navigationTitle(store.liveBrowser?.title.isEmpty == false ? store.liveBrowser!.title : "实时浏览器视窗")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                }
            }
            .task {
                if let u = store.liveBrowser?.url, !u.isEmpty {
                    urlInput = u
                }
                await pollFramesLoop()
            }
            .onChange(of: store.liveBrowser?.url) { _, nextUrl in
                if let nextUrl, !nextUrl.isEmpty {
                    urlInput = nextUrl
                }
            }
        }
    }

    private func pollFramesLoop() async {
        while !Task.isCancelled {
            if let api = store.api {
                if let state: LiveBrowserState = try? await api.request(path: "/api/live/browser", timeout: 5) {
                    store.liveBrowser = state
                }
                if store.liveBrowser?.active == true,
                   let data = try? await api.fetchAuthorizedData(pathOrURL: "/api/live/browser/frame?refresh=1", timeout: 6),
                   !data.isEmpty,
                   let img = UIImage(data: data) {
                    frameImage = img
                }
            }
            try? await Task.sleep(for: .milliseconds(650))
        }
    }
}
