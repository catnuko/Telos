import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

enum MainChatAppearance {
    static let sizeKey = "telos.mainChat.fontSize"
    static let standard = 17.0
    static let range = 13.0...25.0
    static let avatarKey = "telos.mainChat.avatarDiameter"
    static let defaultAvatar = 62.0
    static let avatarRange = 36.0...110.0
}

// Keep the system's Dynamic Type styles for side chats and for the default setting.
private struct ChatType: EnvironmentKey {
    static let defaultValue = ChatType(size: nil)
    let size: CGFloat?

    var body: Font { size.map { .system(size: $0) } ?? .body }
    var quote: Font { size.map { .system(size: $0 * 16 / 17) } ?? .callout }
    var code: Font { size.map { .system(size: $0 * 14 / 17, design: .monospaced) } ?? .footnote.monospaced() }

    func heading(_ level: Int) -> Font {
        let base: Font = level == 1 ? .headline : .subheadline
        let font = size.map { Font.system(size: level == 1 ? $0 : $0 * 15 / 17) } ?? base
        return font.weight(level <= 2 ? .bold : .semibold)
    }
}

private extension EnvironmentValues {
    var chatType: ChatType {
        get { self[ChatType.self] }
        set { self[ChatType.self] = newValue }
    }
}

struct ChatTabView: View {
    @AppStorage(MainChatAppearance.sizeKey) private var chatSize = MainChatAppearance.standard
    @AppStorage(MainChatAppearance.avatarKey) private var avatarDiameter = MainChatAppearance.defaultAvatar
    @ScaledMetric(relativeTo: .body) private var systemSize: CGFloat = 17

    private var chatType: ChatType {
        guard !isSideSession, chatSize != MainChatAppearance.standard else { return .defaultValue }
        return ChatType(size: systemSize * chatSize / MainChatAppearance.standard)
    }

    @Bindable var store: TelosStore
    @State private var draftText: String = ""
    @State private var stagedAttachments: [PendingAttachmentDraft] = []
    @State private var selectedPhotoItems: [PhotosPickerItem] = []
    @State private var showPhotoPicker: Bool = false
    @State private var showCameraPicker: Bool = false
    @State private var showFileImporter: Bool = false
    @State private var showRenameAlert: Bool = false
    @State private var nicknameDraft: String = ""
    @State private var isSending: Bool = false
    @FocusState private var composerFocused: Bool

    private static let bottomAnchorID = "chat-bottom-anchor"

    private var isSideSession: Bool {
        guard let cur = store.activeSession, let main = store.mainSession else { return false }
        return cur.id != main.id
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                // Other sessions already show pending approvals in the drawer and the goals tab.
                // Conversation Stream
                conversationStreamView

                // Composer sits directly inside VStack so ScrollView's actual frame resizes
                // in 1:1 lockstep with both the composer and system/third-party keyboard animations.
                NativeComposerBar(
                    store: store,
                    draftText: $draftText,
                    stagedAttachments: $stagedAttachments,
                    isSending: isSending,
                    composerFocused: $composerFocused,
                    onPickPhotos: { showPhotoPicker = true },
                    onTakePhoto: { showCameraPicker = true },
                    onPickFile: { showFileImporter = true },
                    onSend: { await handleSend() }
                )
                .padding(.top, 6)
            }
            .environment(\.chatType, chatType)
            .background { LiquidAmbientBackdrop() }
            .toolbar(.hidden, for: .navigationBar)
            .safeAreaInset(edge: .top, spacing: 0) {
                ChatFloatingTopBar(
                    store: store,
                    avatarDiameter: isSideSession ? MainChatAppearance.defaultAvatar : avatarDiameter,
                    hasOtherActivity: store.pendingApprovals.contains { $0.sessionId != store.activeSession?.id }
                        || store.runsById.values.contains {
                            $0.sessionId != store.activeSession?.id && $0.agent == "dispatcher" && $0.status == "running"
                        }
                )
            }
            .onChange(of: store.draftInjectionText) { _, injected in
                guard let injected, !injected.isEmpty else { return }
                draftText = injected
                store.draftInjectionText = nil
                composerFocused = true
            }
            .onAppear {
                if let injected = store.draftInjectionText, !injected.isEmpty {
                    draftText = injected
                    store.draftInjectionText = nil
                    composerFocused = true
                }
            }

            .sheet(isPresented: $store.showLiveBrowserSheet) {
                LiveBrowserSheet(store: store)
            }
            .sheet(item: $store.inspectingResourceFromChat) { res in
                ResourceEditorSheet(store: store, resource: res)
            }
            .fullScreenCover(isPresented: $store.showAssistantProfileSheet) {
                AssistantProfileSheet(store: store)
            }
            .alert("修改助手称呼", isPresented: $showRenameAlert) {
                TextField("输入助手名字", text: $nicknameDraft)
                Button("取消", role: .cancel) {}
                Button("保存") {
                    let clean = nicknameDraft
                    Task { _ = await store.updateAssistantName(clean) }
                }
            }
            .photosPicker(
                isPresented: $showPhotoPicker,
                selection: $selectedPhotoItems,
                maxSelectionCount: 6,
                matching: .images
            )
            .onChange(of: selectedPhotoItems) { _, newItems in
                guard !newItems.isEmpty else { return }
                Task {
                    await loadPickedPhotos(newItems)
                    selectedPhotoItems = []
                }
            }
            .fullScreenCover(isPresented: $showCameraPicker) {
                CameraCapturePicker { image in
                    appendUIImageAttachment(image, defaultName: "photo-\(Int(Date().timeIntervalSince1970)).jpg")
                }
                .ignoresSafeArea()
            }
            .fileImporter(
                isPresented: $showFileImporter,
                allowedContentTypes: [.item],
                allowsMultipleSelection: true
            ) { result in
                if case .success(let urls) = result {
                    for url in urls {
                        appendFileURLAttachment(url)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var conversationStreamView: some View {
        let run = store.activeRunningRun
        let timeline = store.chatTimeline(runningID: run?.id)
        let last = timeline.last
        let sentID = last?.role == "user" ? last?.id : nil
        Group {
            if #available(iOS 18.0, *) {
                ModernChatScrollContainer(update: sentID) {
                    conversationStreamContent(timeline, run: run)
                }
            } else {
                LegacyChatScrollContainer(bottomAnchorID: Self.bottomAnchorID, update: sentID) {
                    conversationStreamContent(timeline, run: run)
                }
            }
        }
        .id(store.activeSession?.id)
    }

    private func conversationStreamContent(_ timeline: TelosStore.ChatTimeline, run: TelosRun?) -> some View {
        LazyVStack(spacing: 14) {
            if isSideSession, let cur = store.activeSession {
                Text("旁聊 · \(cur.title)")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 5)
                    .telosGlassCapsule()
                    .padding(.top, 2)
            }

            let visibleMessages = timeline.visible
            if visibleMessages.isEmpty {
                EmptyChatHeroView { quickPrompt in
                    draftText = quickPrompt
                    composerFocused = true
                }
                .padding(.top, 28)
            } else {
                ForEach(visibleMessages) { msg in
                    MessageRowView(
                        message: msg,
                        tools: timeline.toolsByMessage[msg.id] ?? [],
                        store: store
                    )
                    .equatable()
                    .id(msg.id)
                }
            }

            // Generative UI cards from runs that haven't emitted text yet
            let pendingRunTools = timeline.pendingTools
            if !pendingRunTools.isEmpty {
                GenerativeUICardsStackView(tools: pendingRunTools, store: store)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            // Active inline pending approvals for current session
            ForEach(store.activeSessionPendingApprovals) { approval in
                InlineApprovalCard(approval: approval, store: store)
                    .id("approval-\(approval.id)")
            }

            // Compact Muse-style animated typing dots while awaiting assistant reply text
            if let run {
                let lastMsg = visibleMessages.last
                let isStreamingIntoLastBubble = lastMsg?.role == "assistant"
                    && lastMsg?.runId == run.id
                    && lastMsg?.intermediate != true
                    && !(lastMsg?.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                if !isStreamingIntoLastBubble {
                    RunningStatusPill(run: run, store: store)
                }
            }

            Color.clear
                .frame(height: 6)
                .id(Self.bottomAnchorID)
        }
        .padding(.horizontal, 14)
        .padding(.top, 8)
        .padding(.bottom, 8)
    }

    private func handleSend() async {
        guard !isSending else { return }
        let textToSend = draftText
        let attachmentsToSend = stagedAttachments
        isSending = true
        let ok = await store.sendMessage(text: textToSend, drafts: attachmentsToSend)
        isSending = false
        if ok {
            draftText = ""
            stagedAttachments.removeAll()
        }
    }

    private func loadPickedPhotos(_ items: [PhotosPickerItem]) async {
        for (idx, item) in items.enumerated() {
            if let data = try? await item.loadTransferable(type: Data.self),
               let img = UIImage(data: data) {
                let compressed = img.jpegData(compressionQuality: 0.84) ?? data
                stagedAttachments.append(
                    PendingAttachmentDraft(
                        name: "image-\(Int(Date().timeIntervalSince1970))-\(idx + 1).jpg",
                        mimeType: "image/jpeg",
                        data: compressed,
                        previewImage: img
                    )
                )
            }
        }
    }

    private func appendUIImageAttachment(_ image: UIImage, defaultName: String) {
        guard let jpeg = image.jpegData(compressionQuality: 0.84) else { return }
        stagedAttachments.append(
            PendingAttachmentDraft(
                name: defaultName,
                mimeType: "image/jpeg",
                data: jpeg,
                previewImage: image
            )
        )
    }

    private func appendFileURLAttachment(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url), data.count <= 15 * 1024 * 1024 else {
            store.showToast(level: "warn", text: "文件无法读取或超过 15MB 限制")
            return
        }
        let ext = url.pathExtension
        let utType = UTType(filenameExtension: ext)
        let mime = utType?.preferredMIMEType ?? "application/octet-stream"
        stagedAttachments.append(
            PendingAttachmentDraft(
                name: url.lastPathComponent,
                mimeType: mime,
                data: data,
                previewImage: mime.hasPrefix("image/") ? UIImage(data: data) : nil
            )
        )
    }
}

// MARK: - Native ScrollPosition + ScrollGeometry Chat Container (iOS 18+ with iOS 17 Fallback)

@available(iOS 18.0, *)
private struct ModernChatScrollContainer<Content: View>: View {
    let update: String?
    @ViewBuilder let content: () -> Content

    @State private var position = ScrollPosition(edge: .bottom)
    @State private var followsBottom = true
    @State private var scrollPhase = ScrollPhase.idle
    @State private var reachedBottomDuringDeceleration = false

    private struct Metrics: Equatable {
        let contentHeight: CGFloat
        let viewportHeight: CGFloat
        let atBottom: Bool

        init(_ geometry: ScrollGeometry) {
            contentHeight = geometry.contentSize.height
            // The safe-area header shifts the offset origin to -contentInsets.top.
            viewportHeight = geometry.containerSize.height + geometry.contentInsets.top
            atBottom = contentHeight - viewportHeight - geometry.contentOffset.y <= 16
        }
    }

    var body: some View {
        ScrollView {
            content().scrollTargetLayout()
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollDismissesKeyboard(.interactively)
        .onScrollPhaseChange { previous, phase, context in
            scrollPhase = phase
            let atBottom = Metrics(context.geometry).atBottom
            switch phase {
            case .decelerating:
                reachedBottomDuringDeceleration = atBottom
            case .idle:
                if previous == .interacting || previous == .decelerating {
                    followsBottom = atBottom || (previous == .decelerating && reachedBottomDuringDeceleration)
                }
                if followsBottom && !atBottom { position.scrollTo(edge: .bottom) }
            default:
                break
            }
        }
        .onScrollGeometryChange(for: Metrics.self) { Metrics($0) } action: { old, new in
            // Text can add several lines between hitting the bottom and the end
            // of the bounce. Remember the hit, but never scroll during the gesture.
            if scrollPhase == .decelerating && new.atBottom {
                reachedBottomDuringDeceleration = true
            }
            guard scrollPhase == .idle, followsBottom, !new.atBottom,
                  old.contentHeight != new.contentHeight || old.viewportHeight != new.viewportHeight else { return }
            position.scrollTo(edge: .bottom)
        }
        .onChange(of: update) { _, id in
            guard id != nil, scrollPhase == .idle else { return }
            followsBottom = true
            position.scrollTo(edge: .bottom)
        }
        .task(id: TelosNotices.shared.targetMessage) {
            guard let id = TelosNotices.shared.targetMessage else { return }
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled, scrollPhase == .idle else { return }
            followsBottom = false
            position.scrollTo(id: id, anchor: .center)
            TelosNotices.shared.targetMessage = nil
        }
        .overlay(alignment: .bottom) {
            if !followsBottom {
                ScrollToBottomArrowButton {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    followsBottom = true
                    withAnimation(.easeOut(duration: 0.28)) { position.scrollTo(edge: .bottom) }
                }
                .padding(.bottom, 12)
            }
        }
    }
}

private struct LegacyChatScrollContainer<Content: View>: View {
    let bottomAnchorID: String
    let update: String?
    @ViewBuilder let content: () -> Content
    @State private var followsBottom = true
    @GestureState private var dragging = false

    private struct Metrics: Equatable {
        let height: CGFloat
        let atBottom: Bool
    }

    var body: some View {
        GeometryReader { viewport in
            ScrollViewReader { proxy in
                ScrollView {
                    content()
                        .onGeometryChange(for: Metrics.self) { geo in
                            let frame = geo.frame(in: .named(bottomAnchorID))
                            return Metrics(height: frame.height, atBottom: frame.maxY <= viewport.size.height + 16)
                        } action: { metrics in
                            if dragging || !followsBottom {
                                followsBottom = metrics.atBottom
                            } else if !metrics.atBottom {
                                proxy.scrollTo(bottomAnchorID, anchor: .bottom)
                            }
                        }
                }
                .coordinateSpace(name: bottomAnchorID)
                .scrollDismissesKeyboard(.interactively)
                .simultaneousGesture(DragGesture(minimumDistance: 2).updating($dragging) { _, state, _ in
                    state = true
                })
                .overlay(alignment: .bottom) {
                    if !followsBottom {
                        ScrollToBottomArrowButton {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            followsBottom = true
                            withAnimation(.easeOut(duration: 0.25)) {
                                proxy.scrollTo(bottomAnchorID, anchor: .bottom)
                            }
                        }
                        .padding(.bottom, 12)
                    }
                }
                .onChange(of: update) { _, id in
                    guard id != nil, !dragging else { return }
                    followsBottom = true
                    proxy.scrollTo(bottomAnchorID, anchor: .bottom)
                }
                .task(id: TelosNotices.shared.targetMessage) {
                    guard let id = TelosNotices.shared.targetMessage else { return }
                    try? await Task.sleep(for: .milliseconds(350))
                    guard !Task.isCancelled, !dragging else { return }
                    followsBottom = false
                    proxy.scrollTo(id, anchor: .center)
                    TelosNotices.shared.targetMessage = nil
                }
            }
        }
    }
}

private struct ScrollToBottomArrowButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "arrow.down")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(.primary)
                .frame(width: 38, height: 38)
                .telosGlassCapsule(interactive: true)
                .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("返回最新聊天记录")
    }
}

// MARK: - Muse-Style Floating Top Header (Left Side-Chat Drawer = | Center Avatar + Name Pill | Symmetric Right Spacer)

// Keep the material behind the controls so only the scrolling messages soften.
private struct ChatHeaderBlur: View {
    let avatarDiameter: CGFloat

    var body: some View {
        Rectangle()
            .fill(.ultraThinMaterial)
            .mask {
                LinearGradient(
                    stops: [
                        .init(color: .black, location: 0),
                        .init(color: .black.opacity(0.96), location: 0.48),
                        .init(color: .black.opacity(0.72), location: 0.64),
                        .init(color: .black.opacity(0.24), location: 0.83),
                        .init(color: .clear, location: 1)
                    ],
                    startPoint: .top, endPoint: .bottom
                )
            }
            .ignoresSafeArea(.container, edges: .top)
            .frame(height: max(54, avatarDiameter * 0.85))
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

private struct ChatFloatingTopBar: View {
    @Bindable var store: TelosStore
    let avatarDiameter: CGFloat
    let hasOtherActivity: Bool

    var body: some View {
        TelosGlassCluster(spacing: 12) {
            HStack(alignment: .top) {
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    withAnimation(.spring(response: 0.30, dampingFraction: 0.88)) {
                        store.showSessionDrawer = true
                    }
                } label: {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: "line.3.horizontal")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 42, height: 42)
                            .telosGlassCapsule(interactive: true)

                        if hasOtherActivity {
                            Circle()
                                .fill(Color.orange)
                                .frame(width: 8, height: 8)
                                .offset(x: -2, y: 2)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("打开旁聊列表")
                .padding(.top, 6)

                Spacer()

                CompanionCenterHeaderBadge(store: store, avatarDiameter: avatarDiameter)

                Spacer()

                // Invisible symmetric layout spacer (no top-right button)
                Color.clear
                    .frame(width: 42, height: 42)
                    .allowsHitTesting(false)
                    .padding(.top, 6)
            }
            .padding(.horizontal, 14)
            .padding(.top, 2)
            .padding(.bottom, 6)
        }
        .background(alignment: .top) {
            ChatHeaderBlur(avatarDiameter: avatarDiameter)
        }
    }
}

// MARK: - Empty Conversation Starter Prompts (No Duplicate Header Title/Avatar)

private struct EmptyChatHeroView: View {
    let onSelectPrompt: (String) -> Void

    private let suggestions = [
        "帮我看看当前项目最近改了哪些文件",
        "帮我梳理接下来要推进的事项并持续跟进",
        "总结一下今天的工作进展并整理待办"
    ]

    var body: some View {
        VStack(spacing: 14) {
            Text("直接发消息调度家里电脑的文件、终端、浏览器与模型资源")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28)

            VStack(spacing: 8) {
                ForEach(suggestions, id: \.self) { item in
                    Button {
                        onSelectPrompt(item)
                    } label: {
                        HStack {
                            Text(item)
                                .font(.footnote)
                                .foregroundStyle(.primary)
                            Spacer()
                            Image(systemName: "arrow.up.left")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 11)
                        .telosGlassCard(cornerRadius: 14, interactive: true)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
        }
    }
}

// MARK: - Message Row, Rich Markdown & Tool Calls

private struct MessageRowView: View, Equatable {
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.store === rhs.store && lhs.message == rhs.message && lhs.tools == rhs.tools
    }

    @Environment(\.chatType) private var chatType
    let message: TelosMessage
    let tools: [ToolCallRecord]
    let store: TelosStore

    private var isUser: Bool { message.role == "user" }

    var body: some View {
        VStack(alignment: isUser ? .trailing : .leading, spacing: 8) {
            if !isUser, let scheduleName = message.scheduleName, !scheduleName.isEmpty {
                HStack(spacing: 5) {
                    Image(systemName: "clock.badge.checkmark")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                    Text("定时汇报 · \(scheduleName)")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .telosGlassCapsule()
            }

            if let attachments = message.attachments, !attachments.isEmpty {
                if attachments.count == 1, let attachment = attachments.first {
                    AuthenticatedAttachmentView(attachment: attachment, store: store)
                } else {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(attachments) { att in
                                AuthenticatedAttachmentView(attachment: att, store: store)
                            }
                        }
                    }
                    .defaultScrollAnchor(isUser ? .trailing : .leading)
                }
            }

            if message.intermediate != true && !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if isUser {
                    Text(message.text)
                        .font(chatType.body)
                        .foregroundStyle(.white)
                        .textSelection(.enabled)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .frame(maxWidth: 310, alignment: .trailing)
                } else {
                    RichAssistantBubble(text: message.text, store: store)
                }
            }

            if !isUser && !tools.isEmpty {
                GenerativeUICardsStackView(tools: tools, store: store)
            }
        }
        .frame(maxWidth: .infinity, alignment: isUser ? .trailing : .leading)
    }
}

private struct RichAssistantBubble: View {
    @Environment(\.chatType) private var chatType
    let text: String
    let store: TelosStore

    private struct Segment {
        let isCode: Bool
        let language: String
        let content: String
    }

    private var segments: [Segment] {
        var out: [Segment] = []
        let lines = text.components(separatedBy: "\n")
        var inCode = false
        var codeLang = ""
        var buffer: [String] = []

        for line in lines {
            if line.hasPrefix("```") {
                if inCode {
                    out.append(Segment(isCode: true, language: codeLang, content: buffer.joined(separator: "\n")))
                    buffer.removeAll()
                    inCode = false
                    codeLang = ""
                } else {
                    if !buffer.isEmpty {
                        out.append(Segment(isCode: false, language: "", content: buffer.joined(separator: "\n")))
                        buffer.removeAll()
                    }
                    inCode = true
                    codeLang = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                }
            } else {
                buffer.append(line)
            }
        }
        if !buffer.isEmpty {
            out.append(Segment(isCode: inCode, language: codeLang, content: buffer.joined(separator: "\n")))
        }
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // A streaming reply appends to the last segment. Keep earlier views mounted.
            ForEach(Array(segments.enumerated()), id: \.offset) { _, seg in
                if seg.isCode && seg.language.lowercased() == "telos-ui",
                   let data = seg.content.data(using: .utf8),
                   let spec = try? JSONDecoder().decode(GenerativeUIPayload.self, from: data) {
                    InlineCustomGenUICard(payload: spec, store: store)
                } else if seg.isCode {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack {
                            Text(seg.language.isEmpty ? "code" : seg.language)
                                .font(.caption2.monospaced().weight(.semibold))
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button {
                                UIPasteboard.general.string = seg.content
                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            } label: {
                                Label("复制", systemImage: "doc.on.doc")
                                    .font(.caption2)
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(Color(.tertiarySystemGroupedBackground))

                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(seg.content)
                                .font(chatType.code)
                                .textSelection(.enabled)
                                .padding(12)
                        }
                    }
                    .background(Color(.systemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.8)
                    )
                } else {
                    let clean = seg.content.trimmingCharacters(in: .newlines)
                    if !clean.isEmpty {
                        MarkdownProseBlocksView(markdownText: clean)
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

private struct MarkdownProseBlocksView: View {
    let markdownText: String

    private enum Block: Equatable {
        case heading(level: Int, text: String)
        case divider
        case quote(String)
        case paragraph(String)
    }

    private var blocks: [Block] {
        var out: [Block] = []
        var paragraphBuffer: [String] = []

        func flushParagraph() {
            guard !paragraphBuffer.isEmpty else { return }
            out.append(.paragraph(paragraphBuffer.joined(separator: "\n")))
            paragraphBuffer.removeAll()
        }

        for rawLine in markdownText.components(separatedBy: "\n") {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty {
                flushParagraph()
                continue
            }
            if trimmed == "---" || trimmed == "***" || trimmed == "___" {
                flushParagraph()
                out.append(.divider)
                continue
            }
            if trimmed.hasPrefix("### ") {
                flushParagraph()
                out.append(.heading(level: 3, text: String(trimmed.dropFirst(4))))
                continue
            }
            if trimmed.hasPrefix("## ") {
                flushParagraph()
                out.append(.heading(level: 2, text: String(trimmed.dropFirst(3))))
                continue
            }
            if trimmed.hasPrefix("# ") {
                flushParagraph()
                out.append(.heading(level: 1, text: String(trimmed.dropFirst(2))))
                continue
            }
            if trimmed.hasPrefix("> ") {
                flushParagraph()
                out.append(.quote(String(trimmed.dropFirst(2))))
                continue
            }
            paragraphBuffer.append(rawLine)
        }
        flushParagraph()
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                ProseBlock(block: block).equatable()
            }
        }
    }

    // Reparse only changed Markdown blocks as the last paragraph grows.
    private struct ProseBlock: View, Equatable {
        @Environment(\.chatType) private var chatType
        let block: Block

        nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.block == rhs.block
        }

        private func inlineAttr(_ raw: String) -> AttributedString {
            (try? AttributedString(
                markdown: raw,
                options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
            )) ?? AttributedString(raw)
        }

        var body: some View {
            switch block {
            case .heading(let level, let title):
                Text(inlineAttr(title))
                    .font(chatType.heading(level))
                    .textSelection(.enabled)
                    .padding(.top, 2)
            case .divider:
                Divider().padding(.vertical, 2)
            case .quote(let q):
                HStack(spacing: 8) {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(Color.accentColor.opacity(0.6))
                        .frame(width: 3)
                    Text(inlineAttr(q))
                        .font(chatType.quote)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            case .paragraph(let p):
                Text(inlineAttr(p))
                    .font(chatType.body)
                    .textSelection(.enabled)
                    .lineSpacing(3)
            }
        }
    }
}

private struct ToolCallsGroupView: View {
    let tools: [ToolCallRecord]
    @State private var expanded: Bool = false

    private var runningCount: Int { tools.filter { $0.status == "running" }.count }
    private var errorCount: Int { tools.filter { $0.status == "error" || $0.status == "denied" }.count }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(.spring(response: 0.28, dampingFraction: 0.82)) {
                    expanded.toggle()
                }
            } label: {
                HStack(spacing: 7) {
                    if runningCount > 0 {
                        ProgressView()
                            .controlSize(.mini)
                    } else if errorCount > 0 {
                        Image(systemName: "exclamationmark.circle.fill")
                            .foregroundStyle(.orange)
                            .font(.caption)
                    } else {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(.green)
                            .font(.caption)
                    }

                    Text(summaryText)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)

                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .telosGlassCapsule(interactive: true)
            }
            .buttonStyle(.plain)

            if expanded {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(tools) { tool in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(tool.name)
                                    .font(.caption.monospaced().weight(.semibold))
                                Spacer()
                                if let ms = tool.durationMs {
                                    Text("\(Int(ms))ms")
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(.secondary)
                                } else {
                                    Text(tool.status)
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            if let args = tool.args?.compactSummary, !args.isEmpty {
                                Text(args)
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                            if let err = tool.error, !err.isEmpty {
                                Text(err)
                                    .font(.caption2)
                                    .foregroundStyle(.red)
                                    .lineLimit(3)
                            } else if let res = tool.result?.trimmingCharacters(in: .whitespacesAndNewlines), !res.isEmpty {
                                Text(res.prefix(240))
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.tertiary)
                                    .lineLimit(3)
                            }
                        }
                        .padding(10)
                        .telosGlassCard(cornerRadius: 12)
                    }
                }
                .padding(.leading, 4)
            }
        }
    }

    private var summaryText: String {
        if let active = tools.last(where: { $0.status == "running" }) {
            return "正在调用 \(active.name)…"
        }
        if tools.count == 1, let only = tools.first {
            return "已调用 \(only.name)"
        }
        return "已完成 \(tools.count) 步工具调用"
    }
}

// MARK: - Authenticated Attachment Thumbnail

private struct AuthenticatedAttachmentView: View {
    let attachment: TelosAttachment
    let store: TelosStore
    @State private var loadedImage: UIImage?
    @State private var originalData: Data?
    @State private var showFullImage: Bool = false

    var body: some View {
        Group {
            if attachment.kind == "image" {
                Button {
                    if loadedImage != nil { showFullImage = true }
                } label: {
                    if let loadedImage {
                        Image(uiImage: loadedImage)
                            .resizable()
                            .scaledToFill()
                            .frame(width: 150, height: 150)
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    } else {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(Color(.secondarySystemGroupedBackground))
                            .frame(width: 150, height: 150)
                            .overlay { ProgressView() }
                    }
                }
                .buttonStyle(.plain)
                .task(id: attachment.id) {
                    guard loadedImage == nil else { return }
                    if attachment.url.hasPrefix("file://"),
                       let localURL = URL(string: attachment.url),
                       let data = try? Data(contentsOf: localURL),
                       let img = UIImage(data: data) {
                        originalData = data
                        loadedImage = img
                        return
                    }
                    guard let api = store.api else { return }
                    if let data = try? await api.fetchAuthorizedData(pathOrURL: attachment.url),
                       let img = UIImage(data: data) {
                        originalData = data
                        loadedImage = img
                    }
                }
                .accessibilityLabel("查看图片，" + attachment.name)
                .chatImageSaveMenu(data: originalData)
                .fullScreenCover(isPresented: $showFullImage) {
                    if let loadedImage, let originalData {
                        ChatImagePreview(image: loadedImage, originalData: originalData)
                    }
                }
            } else {
                HStack(spacing: 8) {
                    Image(systemName: "doc.fill")
                        .foregroundStyle(Color.accentColor)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(attachment.name)
                            .font(.caption.weight(.medium))
                            .lineLimit(1)
                        Text(ByteCountFormatter.string(fromByteCount: Int64(attachment.size), countStyle: .file))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
        }
    }
}

// MARK: - Inline Human-in-the-Loop Approval Card

struct InlineApprovalCard: View {
    let approval: TelosApproval
    let store: TelosStore
    @State private var busy: Bool = false

    private var isResourceProposal: Bool {
        approval.tool == "resource_create" || approval.ui?.kind == "resource_card"
    }

    var body: some View {
        if isResourceProposal {
            ResourceProposalApprovalCard(
                approval: approval,
                snapshot: approval.ui?.resource,
                store: store
            )
        } else {
            standardApprovalBody
        }
    }

    private var standardApprovalBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: isResourceProposal ? "cube.box.fill" : "hand.raised.circle.fill")
                    .font(.title3)
                    .foregroundStyle(isResourceProposal ? .cyan : .orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text(approval.title)
                        .font(.subheadline.weight(.semibold))
                    Text(isResourceProposal ? "统一资源沉淀确认" : "工具：\(approval.tool)")
                        .font(.caption2.monospaced())
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }

            if !approval.detail.isEmpty {
                Text(approval.detail)
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(8)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            TelosGlassCluster(spacing: 10) {
                HStack(spacing: 10) {
                    Button(role: isResourceProposal ? nil : .destructive) {
                        Task {
                            busy = true
                            await store.resolveApproval(approval, approved: false)
                            busy = false
                        }
                    } label: {
                        Text(isResourceProposal ? "暂不创建" : "拒绝")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .telosGlassButtonStyle()
                    .disabled(busy)

                    Button {
                        Task {
                            busy = true
                            await store.resolveApproval(approval, approved: true)
                            busy = false
                        }
                    } label: {
                        Text(isResourceProposal ? "确认创建" : "批准执行")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .telosGlassButtonStyle(prominent: true)
                    .disabled(busy)
                }
            }
        }
        .padding(14)
        .telosGlassCard(cornerRadius: 20, tint: (isResourceProposal ? Color.cyan : Color.orange).opacity(0.14))
    }
}

private struct RunningStatusPill: View {
    let run: TelosRun
    let store: TelosStore

    var body: some View {
        HStack {
            TimelineView(.animation) { timeline in
                let t = timeline.date.timeIntervalSinceReferenceDate
                HStack(spacing: 6) {
                    ForEach(0..<3, id: \.self) { index in
                        let phase = t * 5.2 - Double(index) * 0.75
                        let wave = sin(phase)
                        let yOffset = CGFloat(-wave * 3.2)
                        let opacity = 0.42 + 0.48 * ((wave + 1.0) / 2.0)

                        Circle()
                            .fill(Color.secondary.opacity(opacity))
                            .frame(width: 7.5, height: 7.5)
                            .offset(y: yOffset)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 15)
                .background(Color(.secondarySystemGroupedBackground), in: Capsule())
            }
            Spacer(minLength: 0)
        }
        .accessibilityLabel("\(store.assistantName) 正在输入")
    }
}

// MARK: - Native Floating Glass Composer Bar

private struct NativeComposerBar: View {
    @Environment(\.chatType) private var chatType
    @Bindable var store: TelosStore
    @Binding var draftText: String
    @Binding var stagedAttachments: [PendingAttachmentDraft]
    let isSending: Bool
    var composerFocused: FocusState<Bool>.Binding
    let onPickPhotos: () -> Void
    let onTakePhoto: () -> Void
    let onPickFile: () -> Void
    let onSend: () async -> Void

    private var canSend: Bool {
        !isSending && (!draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !stagedAttachments.isEmpty)
    }

    var body: some View {
        VStack(spacing: 8) {
            if !stagedAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(stagedAttachments) { item in
                            ZStack(alignment: .topTrailing) {
                                if let img = item.previewImage {
                                    Image(uiImage: img)
                                        .resizable()
                                        .scaledToFill()
                                        .frame(width: 60, height: 60)
                                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                } else {
                                    VStack(spacing: 4) {
                                        Image(systemName: "doc.fill")
                                            .font(.title3)
                                            .foregroundStyle(Color.accentColor)
                                        Text(item.name)
                                            .font(.caption2)
                                            .lineLimit(1)
                                    }
                                    .frame(width: 78, height: 60)
                                    .padding(.horizontal, 4)
                                    .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }

                                Button {
                                    stagedAttachments.removeAll { $0.id == item.id }
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .symbolRenderingMode(.palette)
                                        .foregroundStyle(.white, .black.opacity(0.65))
                                        .font(.caption)
                                }
                                .offset(x: 4, y: -4)
                            }
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.top, 6)
                }
            }

            TelosGlassCluster(spacing: 8) {
                HStack(alignment: .bottom, spacing: 8) {
                    Menu {
                        Button(action: onPickPhotos) {
                            Label("从相册选择图片", systemImage: "photo.on.rectangle")
                        }
                        Button(action: onTakePhoto) {
                            Label("拍照上传", systemImage: "camera")
                        }
                        Button(action: onPickFile) {
                            Label("上传文件", systemImage: "folder")
                        }
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 18, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 40, height: 40)
                            .telosGlassCapsule(interactive: true)
                    }

                    TextField(
                        store.activeRunningRun != nil ? "随时插话补充或调整方向…" : "发消息给 \(store.assistantName)…",
                        text: $draftText,
                        axis: .vertical
                    )
                    .font(chatType.body)
                    .lineLimit(1...6)
                    .focused(composerFocused)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .telosGlassCard(cornerRadius: 21, interactive: true)

                    Button {
                        Task { await onSend() }
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(canSend ? .white : .secondary)
                            .frame(width: 40, height: 40)
                            .telosGlassCapsule(tint: canSend ? .accentColor : nil, interactive: canSend)
                    }
                    .disabled(!canSend)
                    .accessibilityLabel("发送")
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 6)
            }
        }
    }
}

// MARK: - Session Switcher Drawer Sheet

private struct SessionDrawerSheet: View {
    @Bindable var store: TelosStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let main = store.mainSession {
                    Section("主会话") {
                        sessionRow(main, isMain: true)
                    }
                }

                Section("旁聊分支") {
                    if store.sideSessions.isEmpty {
                        Text("暂无旁聊分支，点击右上角可开启独立话题")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(store.sideSessions) { session in
                            sessionRow(session, isMain: false)
                                .swipeActions(edge: .trailing) {
                                    Button(role: .destructive) {
                                        Task { await store.deleteSession(session.id) }
                                    } label: {
                                        Label("删除", systemImage: "trash")
                                    }
                                }
                        }
                    }
                }
            }
            .navigationTitle("会话空间")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await store.createNewSession() }
                    } label: {
                        Label("新旁聊", systemImage: "plus")
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func sessionRow(_ session: TelosSession, isMain: Bool) -> some View {
        let isSelected = store.activeSession?.id == session.id
        Button {
            store.selectSession(session.id)
        } label: {
            HStack(spacing: 10) {
                Image(systemName: isMain ? "sparkles.rectangle.stack.fill" : "bubble.left.and.bubble.right")
                    .foregroundStyle(isSelected ? Color.accentColor : .secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(isMain ? store.assistantName : session.title)
                        .font(.subheadline.weight(isSelected ? .semibold : .regular))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(Date(timeIntervalSince1970: session.updatedAt / 1000).formatted(date: .abbreviated, time: .shortened))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Color.accentColor)
                }
            }
        }
    }
}
