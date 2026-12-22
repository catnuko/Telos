import SwiftUI
import UIKit

@main
struct TelosMobileApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @State private var store = TelosStore()

    var body: some Scene {
        WindowGroup {
            RootContainerView(store: store)
                .onChange(of: scenePhase) { _, nextPhase in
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
            .overlay(alignment: .top) {
                if let banner = store.toast {
                    ToastCapsuleOverlay(banner: banner) {
                        withAnimation(.spring(response: 0.25, dampingFraction: 0.86)) {
                            store.toast = nil
                        }
                    }
                    .frame(width: geo.size.width)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .zIndex(50)
                }
            }
            .animation(.spring(response: 0.3, dampingFraction: 0.84), value: store.toast)
            .sheet(isPresented: $store.authLocked) {
                PasscodeUnlockSheet(store: store)
            }
        }
    }
}

private struct ToastCapsuleOverlay: View {
    let banner: ToastBanner
    var onDismiss: () -> Void = {}

    private var iconName: String {
        switch banner.level {
        case "error": return "xmark.octagon.fill"
        case "warn": return "exclamationmark.triangle.fill"
        default: return "checkmark.circle.fill"
        }
    }

    private var iconColor: Color {
        switch banner.level {
        case "error": return .red
        case "warn": return .orange
        default: return .green
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: iconName)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(iconColor)
                .padding(.top, 1)

            Text(banner.text)
                .font(.footnote.weight(.medium))
                .foregroundStyle(.primary)
                .multilineTextAlignment(.leading)
                .lineLimit(5)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .telosGlassCard(cornerRadius: 18, tint: iconColor.opacity(0.16), interactive: false)
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
        .padding(.horizontal, 16)
        .contentShape(Rectangle())
        .onTapGesture(perform: onDismiss)
    }
}
