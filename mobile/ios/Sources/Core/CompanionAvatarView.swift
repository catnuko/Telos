import AVFoundation
import SwiftUI
import UIKit

enum CompanionMood: String, CaseIterable, Sendable {
    case idle
    case thinking
    case talking
    case happy
    case sleeping
}

// MARK: - Muted Seamless Looping Mascot Video Layer

private final class MascotPlayerUIView: UIView {
    private static var didConfigureAmbientAudio = false

    override class var layerClass: AnyClass { AVPlayerLayer.self }

    private var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    private var queuePlayer: AVQueuePlayer?
    private var looper: AVPlayerLooper?
    private var currentMood: CompanionMood?
    private var foregroundObserver: NSObjectProtocol?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isUserInteractionEnabled = false
        playerLayer.videoGravity = .resizeAspectFill
        playerLayer.backgroundColor = UIColor.clear.cgColor

        if !Self.didConfigureAmbientAudio {
            Self.didConfigureAmbientAudio = true
            try? AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default, options: [.mixWithOthers])
        }

        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.queuePlayer?.play()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    deinit {
        if let foregroundObserver {
            NotificationCenter.default.removeObserver(foregroundObserver)
        }
        queuePlayer?.pause()
    }

    func updateMood(_ mood: CompanionMood) {
        if currentMood == mood, let player = queuePlayer {
            if player.timeControlStatus != .playing {
                player.play()
            }
            return
        }
        currentMood = mood

        guard let url = Bundle.main.url(forResource: mood.rawValue, withExtension: "mp4")
                ?? Bundle.main.url(forResource: mood.rawValue, withExtension: "mp4", subdirectory: "Mascot") else {
            return
        }

        let asset = AVURLAsset(url: url)
        let templateItem = AVPlayerItem(asset: asset)
        let player = AVQueuePlayer()
        player.isMuted = true
        player.preventsDisplaySleepDuringVideoPlayback = false
        player.audiovisualBackgroundPlaybackPolicy = .pauses

        let newLooper = AVPlayerLooper(player: player, templateItem: templateItem)
        playerLayer.player = player
        looper = newLooper
        queuePlayer = player
        player.play()
    }
}

private struct MascotLoopingVideoRepresentable: UIViewRepresentable {
    let mood: CompanionMood

    func makeUIView(context: Context) -> MascotPlayerUIView {
        let view = MascotPlayerUIView()
        view.updateMood(mood)
        return view
    }

    func updateUIView(_ uiView: MascotPlayerUIView, context: Context) {
        uiView.updateMood(mood)
    }
}

// MARK: - Circular Companion Avatar + Top-Center Name Pill Badge

struct CompanionAvatarView: View {
    let mood: CompanionMood
    var customImage: UIImage? = nil
    var size: CGFloat = 62

    var body: some View {
        ZStack {
            if let customImage {
                Image(uiImage: customImage)
                    .resizable()
                    .scaledToFill()
            } else {
                Image("MascotAvatar")
                    .resizable()
                    .scaledToFill()

                MascotLoopingVideoRepresentable(mood: mood)
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .overlay(
            Circle()
                .strokeBorder(Color.white.opacity(0.24), lineWidth: 1.0)
        )
        // Flatten UIViewRepresentable AVPlayerLayer so SwiftUI badges always composite strictly in front
        .compositingGroup()
    }
}

struct CompanionCenterHeaderBadge: View {
    @Bindable var store: TelosStore

    private var statusColor: Color {
        store.wsConnected ? Color.green : Color.gray.opacity(0.75)
    }

    var body: some View {
        let activity = store.activeActivitySummary

        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            if let activity, activity.opensBrowser {
                store.showLiveBrowserSheet = true
            } else {
                store.assistantProfileInitialTab = "activities"
                store.showAssistantProfileSheet = true
            }
        } label: {
            VStack(spacing: 6) {
                CompanionAvatarView(
                    mood: store.companionMood,
                    customImage: store.customAvatarImage,
                    size: 62
                )
                .shadow(color: .black.opacity(0.22), radius: 10, y: 4)

                // Muse 原版黑色名字胶囊：空闲时仅展示「● 昵称」，工作时同一个黑色背景向下自然扩展显示动作提示，结束时平滑缩回
                VStack(spacing: 3) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(statusColor)
                            .frame(width: 7.5, height: 7.5)

                        Text(store.assistantName)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Color.white)
                            .lineLimit(1)
                    }

                    if let activity {
                        TimelineView(.animation(minimumInterval: 1.0 / 20.0)) { timeline in
                            let pulse = 0.55 + 0.45 * ((sin(timeline.date.timeIntervalSinceReferenceDate * 4.2) + 1.0) / 2.0)
                            HStack(spacing: 4.5) {
                                Image(systemName: activity.icon)
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(activity.opensBrowser ? Color.orange : Color.cyan)
                                    .opacity(pulse)

                                Text(activity.text)
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(Color.white.opacity(0.84))
                                    .lineLimit(1)
                            }
                        }
                        .transition(.opacity.combined(with: .move(edge: .top)))
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, activity == nil ? 5 : 6.5)
                .background(
                    RoundedRectangle(cornerRadius: activity == nil ? 14 : 15, style: .continuous)
                        .fill(Color.black.opacity(0.82))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: activity == nil ? 14 : 15, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.14), lineWidth: 0.7)
                )
                .shadow(color: .black.opacity(0.22), radius: 7, y: 3)
            }
            // 顶部对齐固定最小高度，保证黑色胶囊向下扩展/缩回时聊天列表零抖动
            .frame(minHeight: 112, alignment: .top)
        }
        .buttonStyle(.plain)
        .animation(.spring(response: 0.28, dampingFraction: 0.84), value: activity)
        .accessibilityLabel(activity?.text ?? "\(store.assistantName)，点击打开助手主页")
    }
}

