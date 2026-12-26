import SwiftUI
import UIKit

@main
struct TelosMobileApp: App {
    @UIApplicationDelegateAdaptor(TelosAppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase
    @State private var store = TelosStore()

    var body: some Scene {
        WindowGroup {
            RootContainerView(store: store)
                .onAppear { TelosNotices.shared.attach(store) }
                .task(id: scenePhase == .active && !store.isPaired) {
                    guard scenePhase == .active, !store.isPaired else { return }
                    while !Task.isCancelled {
                        await store.checkLocalFollowUps()
                        do { try await Task.sleep(for: .seconds(120)) } catch { return }
                    }
                }
                .onChange(of: store.activeSession?.id) { _, _ in TelosNotices.shared.recompute() }
                .onChange(of: store.selectedTab) { _, _ in TelosNotices.shared.recompute() }
                .onChange(of: store.showSessionDrawer) { _, _ in TelosNotices.shared.recompute() }
                .onChange(of: store.showAssistantProfileSheet) { _, _ in TelosNotices.shared.recompute() }
                .onChange(of: store.authLocked) { _, locked in
                    if !locked { TelosNotices.shared.route() }
                }
                .onChange(of: scenePhase) { _, nextPhase in
                    TelosNotices.shared.active = nextPhase == .active
                    if nextPhase == .active { TelosNotices.shared.refresh() }
                    if nextPhase == .active {
                        Task { await store.onAppBecameActive() }
                    }
                }
                .onOpenURL { incoming in
                    Task {
                        if let err = await store.connectWithScanOrInput(incoming.absoluteString) {
                            store.showToast(level: "error", text: err)
                        }
                    }
                }
        }
    }
}

private struct RootContainerView: View {
    @Bindable var store: TelosStore
    @State private var interactiveMenuWidth: CGFloat?

    /// Pre-resolves outline (hollow) SF Symbol template images so SwiftUI TabView
    /// does not auto-substitute filled (`.fill`) variants in the bottom tab bar.
    private static func outlineTabIcon(_ systemName: String) -> Image {
        let config = UIImage.SymbolConfiguration(pointSize: 20, weight: .regular)
        if let uiImage = UIImage(systemName: systemName, withConfiguration: config)?
            .withRenderingMode(.alwaysTemplate) {
            return Image(uiImage: uiImage)
        }
        return Image(systemName: systemName)
    }

    var body: some View {
        GeometryReader { geo in
            let menuWidth = min(332, max(276, round(geo.size.width * 0.80)))
            let visibleMenu = interactiveMenuWidth ?? (store.showSessionDrawer ? menuWidth : 0)
            let progress = menuWidth > 0 ? min(1, max(0, visibleMenu / menuWidth)) : 0
            let cardRadius: CGFloat = 32 * progress
            let isMenuVisibleOrDragging = store.showSessionDrawer || interactiveMenuWidth != nil

            ZStack(alignment: .topLeading) {
                Color(.systemBackground)
                    .ignoresSafeArea()

                // Window-level gesture bridge (works seamlessly in both Standalone Mobile Mode and Connected Host Mode)
                WindowParallelMenuPanBridge(
                    isEnabled: (store.selectedTab == .chat || store.showSessionDrawer)
                        && !store.showAssistantProfileSheet
                        && !store.showLiveBrowserSheet
                        && !store.authLocked,
                    isOpen: $store.showSessionDrawer,
                    interactiveWidth: $interactiveMenuWidth,
                    menuWidth: menuWidth
                )
                .frame(width: 0, height: 0)
                .allowsHitTesting(false)

                // Single Rigid Side-by-Side Horizontal Strip:
                // Left Parallel Menu and Right Main App Card are ALWAYS mounted together and move via ONE shared offset
                HStack(spacing: 0) {
                    ParallelWorkspaceMenuView(
                        store: store,
                        onReturnToMain: {
                            withAnimation(.spring(response: 0.30, dampingFraction: 0.88)) {
                                interactiveMenuWidth = nil
                                store.showSessionDrawer = false
                            }
                        }
                    )
                    .frame(width: menuWidth, height: geo.size.height)
                    .allowsHitTesting(isMenuVisibleOrDragging)
                    .accessibilityHidden(!isMenuVisibleOrDragging)

                    ZStack {
                        TabView(selection: $store.selectedTab) {
                            ChatTabView(store: store)
                                .tabItem {
                                    Self.outlineTabIcon("bubble.left")
                                        .environment(\.symbolVariants, .none)
                                }
                                .badge(TelosNotices.shared.unread.values.reduce(0, +))
                                .tag(MainTab.chat)

                            GoalsTabView(store: store)
                                .tabItem {
                                    Self.outlineTabIcon("checkmark.square")
                                        .environment(\.symbolVariants, .none)
                                }
                                .badge(store.goalsBadgeCount)
                                .tag(MainTab.goals)

                            SpacesTabView(store: store)
                                .tabItem {
                                    Self.outlineTabIcon("square.grid.2x2")
                                        .environment(\.symbolVariants, .none)
                                }
                                .tag(MainTab.spaces)

                            SettingsTabView(store: store)
                                .tabItem {
                                    Self.outlineTabIcon("gearshape")
                                        .environment(\.symbolVariants, .none)
                                }
                                .tag(MainTab.settings)
                        }
                        .safeAreaInset(edge: .bottom, spacing: 0) {
                            if let issue = store.toast {
                                InlineIssue(issue: issue) { store.toast = nil }
                            }
                        }

                        if progress > 0.04 {
                            Color.white.opacity(0.001)
                                .ignoresSafeArea()
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                    withAnimation(.spring(response: 0.30, dampingFraction: 0.88)) {
                                        interactiveMenuWidth = nil
                                        store.showSessionDrawer = false
                                    }
                                }
                        }
                    }
                    .frame(width: geo.size.width, height: geo.size.height)
                    .background(Color(.systemGroupedBackground).ignoresSafeArea())
                    .mask {
                        RoundedRectangle(cornerRadius: cardRadius, style: .continuous)
                            .ignoresSafeArea()
                    }
                    .overlay {
                        if progress > 0.01 {
                            RoundedRectangle(cornerRadius: cardRadius, style: .continuous)
                                .strokeBorder(Color.primary.opacity(0.20 * Double(progress)), lineWidth: 1.0)
                                .ignoresSafeArea()
                                .allowsHitTesting(false)
                        }
                    }
                    .shadow(color: .black.opacity(0.22 * Double(progress)), radius: 18, x: -4, y: 0)
                }
                .frame(width: menuWidth + geo.size.width, height: geo.size.height, alignment: .leading)
                .offset(x: visibleMenu - menuWidth)

            }
            .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
            .sheet(isPresented: $store.authLocked) {
                PasscodeUnlockSheet(store: store)
            }
        }
    }
}

// Reserve space for actionable errors only. No overlay over the top bar or tab controls.
private struct InlineIssue: View {
    let issue: ToastBanner
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(issue.level == "error" ? Color.red : .orange)
            Text(issue.text)
                .font(.footnote)
                .lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: dismiss) {
                Image(systemName: "xmark")
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("关闭提示")
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .background(.regularMaterial)
    }
}
