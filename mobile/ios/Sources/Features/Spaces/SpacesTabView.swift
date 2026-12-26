import SwiftUI
import UIKit

/// Pure AI-generated Spaces (Mini-Apps) tab.
/// 100% Pure SwiftUI + Liquid Glass shell; tapping any Space launches the sandboxed WebView runtime.
struct SpacesTabView: View {
    @Bindable var store: TelosStore
    @State private var searchText: String = ""
    @State private var navPath = NavigationPath()
    @State private var pendingDeleteSpace: TelosSpaceSummary?

    private static let dateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MM/dd HH:mm"
        return f
    }()

    private let inspirationPrompts: [(icon: String, color: Color, title: String, subtitle: String, prompt: String)] = [
        (
            "server.rack",
            .blue,
            "个人资源与截止日台账",
            "统一追踪服务器、订阅、试用账号与临近截止告警，支持搜索筛选和每日自动刷新",
            "帮我在空间里创建一个「个人资源与截止日台账」小应用：顶部显示资源总数、更新时间和「立即刷新」按钮，支持关键词搜索和分类筛选标签（服务器与域名、订阅与节点、账号与试用、收藏网站、交付文件、草稿与清单），高亮展示「临近截止」提醒卡片，下面按分类列出状态，并配置每天早 8 点自动刷新。"
        ),
        (
            "creditcard.fill",
            .orange,
            "订阅与账单到期雷达",
            "按月统计固定开销，自动提前 3 天标橙提醒即将续费或需取消的试用",
            "帮我在空间里创建一个「订阅与账单到期雷达」应用：统计每月与每年总支出，顶部突出展示 7 天内即将续费/到期的服务，支持我点击卡片直接跳回主聊让你跟进取消或续费。"
        ),
        (
            "checklist",
            .green,
            "每日习惯与复盘打卡",
            "轻量离线可用的每日打卡板，点击即保存进度并展示连续天数",
            "帮我在空间里创建一个「每日习惯与复盘打卡」应用：支持离线直接点击打卡并自动通过 window.telos.setData 持久化，展示今日完成进度条、连续打卡天数和一句简短复盘记录。"
        ),
    ]

    private var filteredSpaces: [TelosSpaceSummary] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return store.orderedSpaces }
        return store.orderedSpaces.filter { sp in
            sp.name.lowercased().contains(q)
                || sp.description.lowercased().contains(q)
                || (sp.summary?.lowercased().contains(q) ?? false)
                || (sp.badge?.lowercased().contains(q) ?? false)
        }
    }

    var body: some View {
        NavigationStack(path: $navPath) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if store.orderedSpaces.isEmpty {
                        emptyOnboardingView
                    } else {
                        if store.orderedSpaces.count >= 4 {
                            searchBarView
                        }
                        if filteredSpaces.isEmpty {
                            ContentUnavailableView.search(text: searchText)
                                .padding(.top, 24)
                        } else {
                            LazyVStack(spacing: 12) {
                                ForEach(filteredSpaces) { sp in
                                    spaceCardRow(sp)
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 32)
            }
            .background { LiquidAmbientBackdrop() }
            .navigationTitle("空间")
            .navigationBarTitleDisplayMode(.large)
            .refreshable {
                await store.syncAllSpaceBundlesFromHost()
            }
            .navigationDestination(for: String.self) { spaceId in
                SpaceWebContainerView(spaceId: spaceId, store: store)
            }
            .onAppear {
                consumePendingSpaceOpen()
            }
            .onChange(of: store.activeSpaceIdToOpen) { _, _ in
                consumePendingSpaceOpen()
            }
            .onChange(of: store.selectedTab) { _, nextTab in
                if nextTab == .spaces {
                    consumePendingSpaceOpen()
                }
            }
            .alert("确认删除该空间？", isPresented: Binding(
                get: { pendingDeleteSpace != nil },
                set: { if !$0 { pendingDeleteSpace = nil } }
            )) {
                Button("取消", role: .cancel) { pendingDeleteSpace = nil }
                Button("删除", role: .destructive) {
                    if let target = pendingDeleteSpace {
                        pendingDeleteSpace = nil
                        Task { await store.deleteSpace(id: target.id) }
                    }
                }
            } message: {
                Text("删除「\(pendingDeleteSpace?.name ?? "")」后将同时清理其数据与关联的自动刷新任务。")
            }
        }
    }

    private func consumePendingSpaceOpen() {
        guard let targetId = store.activeSpaceIdToOpen else { return }
        store.activeSpaceIdToOpen = nil
        navPath = NavigationPath()
        navPath.append(targetId)
    }

    // MARK: - Search Bar

    private var searchBarView: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            TextField("搜索空间名称或摘要…", text: $searchText)
                .font(.subheadline)
                .textInputAutocapitalization(.never)
            if !searchText.isEmpty {
                Button {
                    searchText = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .telosGlassCard(cornerRadius: 14, interactive: false)
    }

    // MARK: - Empty Onboarding (Zero Manual Creation Form; Talk to Assistant)

    private var emptyOnboardingView: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(spacing: 12) {
                Image(systemName: "sparkles.rectangle.stack")
                    .font(.system(size: 38, weight: .light))
                    .foregroundStyle(.blue)
                    .padding(.top, 8)

                Text("让 \(store.assistantName) 为你打造专属应用")
                    .font(.headline)
                    .multilineTextAlignment(.center)

                Text("这里专门存放由对话生成的个人 Web 小应用。无论是资源台账、订阅到期雷达、服务器状态面板还是习惯打卡，直接告诉 \(store.assistantName) 即可即时生成并支持离线打开。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .lineSpacing(3)
            }
            .frame(maxWidth: .infinity)
            .padding(20)
            .telosGlassCard(cornerRadius: 22, interactive: false)

            VStack(alignment: .leading, spacing: 10) {
                Text("试试对 \(store.assistantName) 说")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 4)

                ForEach(inspirationPrompts, id: \.title) { item in
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        if let main = store.mainSession {
                            store.activeSessionId = main.id
                        }
                        store.selectedTab = .chat
                        store.draftInjectionText = item.prompt
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: item.icon)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(item.color)
                                .frame(width: 34, height: 34)
                                .background(item.color.opacity(0.15), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                Text(item.subtitle)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.leading)
                            }
                            Spacer(minLength: 4)
                            Image(systemName: "arrow.up.right")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.tertiary)
                                .padding(.top, 4)
                        }
                        .padding(14)
                        .telosGlassCard(cornerRadius: 18, interactive: true)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    // MARK: - Space Card

    private func spaceCardRow(_ sp: TelosSpaceSummary) -> some View {
        let tint = Self.accentColor(sp.accent)
        let isRefreshing = store.refreshingSpaceIds.contains(sp.id)

        return Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            navPath.append(sp.id)
        } label: {
            VStack(alignment: .leading, spacing: 11) {
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: sp.symbolName)
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(tint)
                        .frame(width: 42, height: 42)
                        .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            Text(sp.name)
                                .font(.headline)
                                .foregroundStyle(.primary)
                                .lineLimit(1)

                            Spacer(minLength: 4)

                            if let badge = sp.badge, !badge.isEmpty {
                                Text(badge)
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(tint)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(tint.opacity(0.14), in: Capsule())
                            }
                        }

                        if let summary = sp.summary, !summary.isEmpty {
                            Text(summary)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.primary.opacity(0.88))
                                .lineLimit(2)
                        } else if !sp.description.isEmpty {
                            Text(sp.description)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                    }
                }

                if let summary = sp.summary, !summary.isEmpty, !sp.description.isEmpty {
                    Text(sp.description)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }

                HStack(spacing: 10) {
                    Label(
                        "更新于 \(Self.dateFormatter.string(from: Date(timeIntervalSince1970: sp.dataUpdatedAt / 1000)))",
                        systemImage: "clock"
                    )
                    .font(.caption2)
                    .foregroundStyle(.secondary)

                    if let cron = sp.autoRefreshCron, !cron.isEmpty {
                        Label("自动刷新", systemImage: "arrow.triangle.2.circlepath")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }

                    Spacer()

                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        Task {
                            _ = await store.triggerSpaceAction(id: sp.id, action: "refresh")
                        }
                    } label: {
                        HStack(spacing: 4) {
                            if isRefreshing {
                                ProgressView()
                                    .controlSize(.mini)
                            } else {
                                Image(systemName: "arrow.clockwise")
                                    .font(.caption2.weight(.semibold))
                            }
                            Text(isRefreshing ? "刷新中" : "刷新")
                                .font(.caption2.weight(.semibold))
                        }
                        .foregroundStyle(tint)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(tint.opacity(0.13), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(isRefreshing)
                }
            }
            .padding(15)
            .telosGlassCard(cornerRadius: 20, tint: tint.opacity(0.05), interactive: true)
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button {
                navPath.append(sp.id)
            } label: {
                Label("打开空间", systemImage: "arrow.up.right.square")
            }

            Button {
                Task { _ = await store.triggerSpaceAction(id: sp.id, action: "refresh") }
            } label: {
                Label("立即刷新数据", systemImage: "arrow.clockwise")
            }

            Button {
                store.openChatFromSpace(
                    space: sp,
                    prompt: "请帮我调整空间「\(sp.name)」（id: \(sp.id)）：",
                    autoSend: false
                )
            } label: {
                Label("让助手修改", systemImage: "wand.and.stars")
            }

            Divider()

            Button(role: .destructive) {
                pendingDeleteSpace = sp
            } label: {
                Label("删除空间", systemImage: "trash")
            }
        }
    }

    private static func accentColor(_ name: String?) -> Color {
        switch (name ?? "blue").lowercased() {
        case "cyan": return .cyan
        case "indigo": return .indigo
        case "purple": return .purple
        case "green": return .green
        case "amber": return .orange
        case "rose": return .pink
        default: return .blue
        }
    }
}
