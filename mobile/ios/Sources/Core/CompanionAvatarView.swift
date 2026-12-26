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

    private final class Clip {
        let mood: CompanionMood
        let player = AVQueuePlayer()
        let looper: AVPlayerLooper
        let layer: AVPlayerLayer

        init(mood: CompanionMood, url: URL) {
            self.mood = mood
            player.isMuted = true
            player.preventsDisplaySleepDuringVideoPlayback = false
            player.audiovisualBackgroundPlaybackPolicy = .pauses
            looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(url: url))
            layer = AVPlayerLayer(player: player)
            layer.videoGravity = .resizeAspectFill
        }

        func detach() {
            player.pause()
            layer.removeFromSuperlayer()
        }
    }

    private var displayed: Clip?
    private var pending: Clip?
    private var readiness: NSKeyValueObservation?
    private var foregroundObserver: NSObjectProtocol?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isUserInteractionEnabled = false
        clipsToBounds = true

        if !Self.didConfigureAmbientAudio {
            Self.didConfigureAmbientAudio = true
            try? AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default, options: [.mixWithOthers])
        }

        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.displayed?.player.play()
            self?.pending?.player.play()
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
        readiness?.invalidate()
        displayed?.player.pause()
        pending?.player.pause()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        displayed?.layer.frame = bounds
        pending?.layer.frame = bounds
        CATransaction.commit()
    }

    func updateMood(_ mood: CompanionMood) {
        guard pending?.mood != mood else { return }
        readiness?.invalidate()
        readiness = nil
        pending?.detach()
        pending = nil
        guard displayed?.mood != mood else { return }
        guard let url = Bundle.main.url(forResource: mood.rawValue, withExtension: "mp4")
                ?? Bundle.main.url(forResource: mood.rawValue, withExtension: "mp4", subdirectory: "Mascot") else {
            return
        }

        // Decode behind the visible layer so rapid mood changes never reveal a blank frame.
        let clip = Clip(mood: mood, url: url)
        pending = clip
        clip.layer.frame = bounds
        layer.insertSublayer(clip.layer, at: 0)
        readiness = clip.layer.observe(\.isReadyForDisplay, options: [.initial, .new]) { [weak self] layer, _ in
            guard layer.isReadyForDisplay else { return }
            DispatchQueue.main.async { [weak self, weak layer] in
                guard let self, let next = self.pending,
                      next.layer === layer, next.layer.isReadyForDisplay else { return }
                self.readiness?.invalidate()
                self.readiness = nil
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                self.displayed?.detach()
                self.displayed = next
                self.pending = nil
                CATransaction.commit()
            }
        }
        clip.player.play()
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

struct CompanionNameLabel: View {
    @Environment(\.colorScheme) private var colorScheme
    let name: String
    let connected: Bool
    let avatarDiameter: CGFloat
    var baseFontSize: CGFloat = 14

    var body: some View {
        let fontSize = baseFontSize * avatarDiameter / MainChatAppearance.defaultAvatar
        HStack(spacing: 6) {
            Circle()
                .fill(connected ? Color.green : Color.gray.opacity(0.75))
                .frame(width: 7.5, height: 7.5)
            Text(name)
                .font(.system(size: fontSize, weight: .semibold))
                .foregroundStyle(colorScheme == .dark ? Color.white : Color.primary)
                .lineLimit(1)
        }
    }
}

private struct CompanionNameGlassModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        content
            .background {
                if colorScheme == .dark {
                    shape.fill(Color.black.opacity(0.82))
                } else {
                    shape.fill(.ultraThinMaterial)
                }
            }
            .overlay {
                shape.strokeBorder(Color.white.opacity(colorScheme == .dark ? 0.14 : 0.65), lineWidth: 0.7)
            }
            .shadow(color: .black.opacity(colorScheme == .dark ? 0.22 : 0.07),
                    radius: colorScheme == .dark ? 7 : 5, y: colorScheme == .dark ? 3 : 2)
    }
}

extension View {
    func companionNameGlass(cornerRadius: CGFloat = 14) -> some View {
        modifier(CompanionNameGlassModifier(cornerRadius: cornerRadius))
    }
}

struct CompanionCenterHeaderBadge: View {
    @Environment(\.colorScheme) private var colorScheme
    @Bindable var store: TelosStore
    let avatarDiameter: CGFloat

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
                    size: avatarDiameter
                )
                .shadow(color: .black.opacity(0.22), radius: 10, y: 4)

                // Reserve both lines at every avatar size so status changes do not resize the scroll view.
                ZStack(alignment: .top) {
                    VStack(spacing: 3) {
                        CompanionNameLabel(name: " ", connected: false, avatarDiameter: avatarDiameter, baseFontSize: 12)
                        Text("正在工作").font(.caption2.weight(.medium))
                    }
                    .padding(.vertical, 7)
                    .hidden()
                    .accessibilityHidden(true)

                    VStack(spacing: 3) {
                        CompanionNameLabel(name: store.assistantName, connected: store.wsConnected, avatarDiameter: avatarDiameter, baseFontSize: 12)

                        if let activity {
                            TimelineView(.animation(minimumInterval: 1.0 / 20.0)) { timeline in
                                let pulse = 0.55 + 0.45 * ((sin(timeline.date.timeIntervalSinceReferenceDate * 4.2) + 1.0) / 2.0)
                                HStack(spacing: 4.5) {
                                    Image(systemName: activity.icon)
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundStyle(activity.opensBrowser ? Color.orange : (colorScheme == .dark ? Color.cyan : Color.teal))
                                        .opacity(pulse)

                                    Text(activity.text)
                                        .font(.caption2.weight(.medium))
                                        .foregroundStyle(colorScheme == .dark ? Color.white.opacity(0.84) : Color.secondary)
                                        .lineLimit(1)
                                }
                            }
                            .transition(.opacity.combined(with: .move(edge: .top)))
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .companionNameGlass(cornerRadius: activity == nil ? 14 : 15)
                    .animation(.spring(response: 0.28, dampingFraction: 0.84), value: activity)
                }
            }
            // 顶部对齐固定最小高度，保证名字胶囊向下扩展/缩回时聊天列表零抖动
            .frame(minHeight: avatarDiameter + 50, alignment: .top)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(activity?.text ?? "\(store.assistantName)，点击打开助手主页")
    }
}

