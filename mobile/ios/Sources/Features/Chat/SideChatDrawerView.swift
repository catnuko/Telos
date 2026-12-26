import SwiftUI
import UIKit

// MARK: - Muse-Style Parallel Workspace Menu (Side-by-Side with Rounded Main Card, IMG_9323.png)

struct ParallelWorkspaceMenuView: View {
    @Bindable var store: TelosStore
    let onReturnToMain: () -> Void

    @State private var searchText: String = ""
    @State private var isCreatingSideChat: Bool = false
    @FocusState private var searchFocused: Bool

    private enum ThreadAlertState {
        case needsApproval
        case running
        case idle
    }

    private func alertState(for sessionId: String) -> ThreadAlertState {
        if store.pendingApprovals.contains(where: { $0.sessionId == sessionId }) {
            return .needsApproval
        }
        if store.runsById.values.contains(where: { $0.sessionId == sessionId && $0.agent == "dispatcher" && $0.status == "running" }) {
            return .running
        }
        return .idle
    }

    private var filteredSideSessions: [TelosSession] {
        func rank(_ s: TelosSession) -> Int {
            switch alertState(for: s.id) {
            case .needsApproval: return 0
            case .running: return 1
            case .idle: return 2
            }
        }
        let sorted = store.sideSessions.sorted { a, b in
            let ra = rank(a)
            let rb = rank(b)
            if ra != rb { return ra < rb }
            return a.updatedAt > b.updatedAt
        }
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return sorted }
        return sorted.filter { session in
            if session.title.lowercased().contains(q) { return true }
            return store.messagesById.values.contains {
                $0.sessionId == session.id && $0.text.lowercased().contains(q)
            }
        }
    }

    private var isMainChatSelected: Bool {
        guard let main = store.mainSession else { return store.selectedTab == .chat }
        return store.selectedTab == .chat && store.activeSession?.id == main.id
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Top Assistant Name Header
            Text(store.assistantName)
                .font(.title2.weight(.bold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .padding(.horizontal, 20)
                .padding(.top, 14)
                .padding(.bottom, 16)

            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 20) {
                    // 1. 选项卡 (只保留「主聊」)
                    VStack(alignment: .leading, spacing: 6) {
                        Text("选项卡")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 12)
                            .padding(.bottom, 2)

                        menuTabRow(
                            title: "主聊",
                            icon: "bubble.left",
                            isSelected: isMainChatSelected,
                            badge: store.mainSession.flatMap { TelosNotices.shared.unread[$0.id] }
                        ) {
                            if let main = store.mainSession {
                                store.selectSession(main.id)
                            }
                            store.selectedTab = .chat
                            onReturnToMain()
                        }
                    }

                    Divider()
                        .opacity(0.35)
                        .padding(.horizontal, 8)

                    // 2. 旁聊列表 (Side Conversations List)
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Text("旁聊列表")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.secondary)
                            if !filteredSideSessions.isEmpty {
                                Text("\(filteredSideSessions.count)")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.tertiary)
                            }
                            Spacer()
                        }
                        .padding(.horizontal, 12)
                        .padding(.bottom, 2)

                        if filteredSideSessions.isEmpty {
                            Text(searchText.isEmpty ? "暂无旁聊，点右下角图标开启独立话题" : "没有匹配的旁聊")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 10)
                        } else {
                            ForEach(filteredSideSessions) { session in
                                sideThreadRow(session)
                            }
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 18)
            }
            .scrollDismissesKeyboard(.interactively)

            // Bottom Floating Liquid Glass Bar: [⚙️ 设置]  [🔍 搜索]  [📝 新旁聊]
            TelosGlassCluster(spacing: 10) {
                HStack(spacing: 10) {
                    Button {
                        searchFocused = false
                        store.selectedTab = .settings
                        onReturnToMain()
                    } label: {
                        Image(systemName: "gearshape")
                            .font(.system(size: 18, weight: .medium))
                            .foregroundStyle(.primary)
                            .frame(width: 44, height: 44)
                            .telosGlassCapsule(interactive: true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("设置")

                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        TextField("搜索", text: $searchText)
                            .font(.subheadline)
                            .focused($searchFocused)
                            .submitLabel(.search)
                        if !searchText.isEmpty {
                            Button {
                                searchText = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 14)
                    .frame(height: 44)
                    .telosGlassCapsule(interactive: true)

                    Button {
                        guard !isCreatingSideChat else { return }
                        searchFocused = false
                        isCreatingSideChat = true
                        Task {
                            await store.createNewSession(title: "新旁聊")
                            store.selectedTab = .chat
                            isCreatingSideChat = false
                            onReturnToMain()
                        }
                    } label: {
                        Image(systemName: "square.and.pencil")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 44, height: 44)
                            .telosGlassCapsule(interactive: true)
                    }
                    .buttonStyle(.plain)
                    .disabled(isCreatingSideChat)
                    .accessibilityLabel("新建旁聊")
                }
                .padding(.horizontal, 14)
                .padding(.top, 8)
                .padding(.bottom, 10)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    @ViewBuilder
    private func menuTabRow(
        title: String,
        icon: String,
        isSelected: Bool,
        badge: Int?,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            UISelectionFeedbackGenerator().selectionChanged()
            action()
        } label: {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 18, weight: isSelected ? .semibold : .regular))
                    .foregroundStyle(.primary)
                    .frame(width: 24)

                Text(title)
                    .font(.body.weight(isSelected ? .semibold : .regular))
                    .foregroundStyle(.primary)
                    .lineLimit(1)

                Spacer()

                if let badge {
                    Text("\(badge)")
                        .font(.caption2.monospaced().weight(.bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Color.accentColor, in: Capsule())
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background {
                if isSelected {
                    Capsule()
                        .fill(Color.primary.opacity(0.12))
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func sideThreadRow(_ session: TelosSession) -> some View {
        let isSelected = store.selectedTab == .chat && store.activeSession?.id == session.id
        let state = alertState(for: session.id)

        HStack(spacing: 8) {
            Button {
                UISelectionFeedbackGenerator().selectionChanged()
                store.selectSession(session.id)
                store.selectedTab = .chat
                onReturnToMain()
            } label: {
                HStack(spacing: 10) {
                    Text(session.title)
                        .font(.body.weight(isSelected ? .semibold : .regular))
                        .foregroundStyle(Color.primary.opacity(isSelected ? 1.0 : 0.88))
                        .lineLimit(1)

                    if let n = TelosNotices.shared.unread[session.id] {
                        Text("\(n)").font(.caption.bold()).foregroundStyle(.white)
                            .padding(.horizontal, 6).background(Color.accentColor, in: Capsule())
                    }
                    if state == .needsApproval {
                        Circle()
                            .fill(Color.orange)
                            .frame(width: 7, height: 7)
                    } else if state == .running {
                        ProgressView()
                            .controlSize(.mini)
                    }

                    Spacer(minLength: 0)
                }
                .padding(.vertical, 11)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Menu {
                Button(role: .destructive) {
                    Task { await store.deleteSession(session.id) }
                } label: {
                    Label("删除旁聊", systemImage: "trash")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.tertiary)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
        }
        .padding(.horizontal, 14)
        .background {
            if isSelected {
                Capsule()
                    .fill(Color.primary.opacity(0.12))
            }
        }
        .contextMenu {
            Button(role: .destructive) {
                Task { await store.deleteSession(session.id) }
            } label: {
                Label("删除旁聊", systemImage: "trash")
            }
        }
    }
}

// MARK: - Window-Level Parallel Split Pan Recognizer
// - Closed (in Main Chat): swipe left-to-right opens the parallel menu alongside the rounded Main Chat card.
// - Open (in Left Menu): EITHER swipe right (left-to-right) OR drag left (right-to-left) smoothly returns to Main Chat!

struct WindowParallelMenuPanBridge: UIViewRepresentable {
    let isEnabled: Bool
    @Binding var isOpen: Bool
    @Binding var interactiveWidth: CGFloat?
    let menuWidth: CGFloat

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> PanAnchorUIView {
        let view = PanAnchorUIView()
        view.coordinator = context.coordinator
        return view
    }

    func updateUIView(_ uiView: PanAnchorUIView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.panGesture.isEnabled = isEnabled
        uiView.attachIfNeeded()
    }

    final class PanAnchorUIView: UIView {
        weak var coordinator: Coordinator?

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            backgroundColor = .clear
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) {
            fatalError("init(coder:) has not been implemented")
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            attachIfNeeded()
        }

        func attachIfNeeded() {
            guard let coordinator else { return }
            if let win = window {
                if coordinator.attachedWindow !== win {
                    coordinator.detach()
                    win.addGestureRecognizer(coordinator.panGesture)
                    coordinator.attachedWindow = win
                }
            } else {
                coordinator.detach()
            }
        }

        deinit {
            coordinator?.detach()
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: WindowParallelMenuPanBridge
        weak var attachedWindow: UIWindow?
        lazy var panGesture: UIPanGestureRecognizer = {
            let g = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
            g.maximumNumberOfTouches = 1
            g.delegate = self
            return g
        }()

        private var startedFromOpen: Bool = false

        init(parent: WindowParallelMenuPanBridge) {
            self.parent = parent
            super.init()
        }

        func detach() {
            if let win = attachedWindow {
                win.removeGestureRecognizer(panGesture)
            }
            attachedWindow = nil
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard parent.isEnabled, let win = attachedWindow else { return false }
            if win.rootViewController?.presentedViewController != nil {
                return false
            }

            let loc = touch.location(in: win)
            if !parent.isOpen {
                // Ignore touches inside bottom TabBar when menu is closed
                if loc.y > win.bounds.height - 88 {
                    return false
                }
                if loc.x > 32 {
                    var node: UIView? = touch.view
                    while let cur = node, cur !== win {
                        if cur is UITextView || cur is UITextField || cur is UISlider || cur is UISwitch {
                            return false
                        }
                        if let scroll = cur as? UIScrollView,
                           scroll.contentSize.width > scroll.bounds.width + 4,
                           scroll.contentOffset.x > 1 {
                            return false
                        }
                        node = cur.superview
                    }
                }
            } else {
                // When open, skip only if actively dragging cursor inside focused search text field
                var node: UIView? = touch.view
                while let cur = node, cur !== win {
                    if let tf = cur as? UITextField, tf.isFirstResponder {
                        return false
                    }
                    node = cur.superview
                }
            }
            return true
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer,
                  let win = attachedWindow else { return false }
            let v = pan.velocity(in: win)
            if parent.isOpen {
                // In the parallel left menu, horizontal swipe in EITHER direction returns to Main Chat!
                return abs(v.x) > abs(v.y) * 1.2
            } else {
                // In Main Chat, left-to-right swipe reveals the parallel left menu
                return v.x > 0 && abs(v.x) > abs(v.y) * 1.25
            }
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            false
        }

        @objc private func handlePan(_ pan: UIPanGestureRecognizer) {
            guard let win = attachedWindow else { return }
            let width = max(1, parent.menuWidth)
            let dx = pan.translation(in: win).x
            let vx = pan.velocity(in: win).x

            switch pan.state {
            case .began:
                startedFromOpen = parent.isOpen
                win.endEditing(true)
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    parent.interactiveWidth = startedFromOpen ? width : 0
                }

            case .changed:
                let clamped: CGFloat
                if startedFromOpen {
                    // Both dragging left (dx < 0) and swiping right (dx > 0) inside the open menu pull back toward Main Chat (0)
                    let pullAmount = abs(dx)
                    clamped = min(width, max(0, width - pullAmount))
                } else {
                    clamped = min(width, max(0, dx))
                }
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    parent.interactiveWidth = clamped
                }

            case .ended, .cancelled, .failed:
                let shouldOpen: Bool
                if pan.state == .cancelled || pan.state == .failed {
                    shouldOpen = startedFromOpen
                } else if startedFromOpen {
                    let shouldClose = abs(dx) > width * 0.18 || abs(vx) > 320
                    shouldOpen = !shouldClose
                } else {
                    shouldOpen = (dx > width * 0.24 || vx > 360)
                }

                withAnimation(.spring(response: 0.30, dampingFraction: 0.86)) {
                    parent.isOpen = shouldOpen
                    parent.interactiveWidth = nil
                }

            default:
                break
            }
        }
    }
}
