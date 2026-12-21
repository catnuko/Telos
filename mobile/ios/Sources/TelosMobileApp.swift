import SwiftUI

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

    var body: some View {
        ZStack(alignment: .top) {
            if store.isPaired {
                TabView(selection: $store.selectedTab) {
                    ChatTabView(store: store)
                        .tabItem {
                            Label("对话", systemImage: "bubble.left.and.bubble.right.fill")
                        }
                        .tag(MainTab.chat)

                    GoalsTabView(store: store)
                        .tabItem {
                            Label("目标", systemImage: "checklist")
                        }
                        .badge(store.goalsBadgeCount)
                        .tag(MainTab.goals)

                    CapabilitiesTabView(store: store)
                        .tabItem {
                            Label("能力", systemImage: "sparkles.rectangle.stack.fill")
                        }
                        .tag(MainTab.capabilities)

                    SettingsTabView(store: store)
                        .tabItem {
                            Label("设置", systemImage: "gearshape.fill")
                        }
                        .tag(MainTab.settings)
                }
            } else {
                ConnectScreen(store: store)
            }

            if let banner = store.toast {
                ToastCapsuleOverlay(banner: banner)
                    .padding(.top, 58)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .zIndex(20)
            }
        }
        .animation(.spring(response: 0.3, dampingFraction: 0.84), value: store.toast)
        .sheet(isPresented: $store.authLocked) {
            PasscodeUnlockSheet(store: store)
        }
    }
}

private struct ToastCapsuleOverlay: View {
    let banner: ToastBanner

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
        HStack(spacing: 8) {
            Image(systemName: iconName)
                .foregroundStyle(iconColor)
            Text(banner.text)
                .font(.footnote.weight(.medium))
                .lineLimit(2)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .telosGlassCapsule(tint: iconColor.opacity(0.14), interactive: false)
        .shadow(color: .black.opacity(0.10), radius: 10, y: 4)
        .padding(.horizontal, 20)
    }
}
