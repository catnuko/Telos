import Photos
import SwiftUI
import UIKit

struct ChatImagePreview: View {
    let image: UIImage
    let originalData: Data
    @Environment(\.dismiss) private var dismiss
    @State private var dragDistance: CGFloat = 0

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
                .opacity(1 - min(dragDistance / 360, 0.85))
            ZoomableChatImage(image: image, onDrag: { dragDistance = $0 }, onRelease: { shouldClose in
                if shouldClose {
                    dismiss()
                } else {
                    withAnimation(.spring(duration: 0.28, bounce: 0.1)) { dragDistance = 0 }
                }
            })
            .chatImageSaveMenu(data: originalData)
            .scaleEffect(1 - min(dragDistance / 1500, 0.16))
            .offset(y: dragDistance)
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(.black.opacity(0.55), in: Circle())
            }
            .accessibilityLabel("关闭图片")
            .padding(12)
            .opacity(1 - min(dragDistance / 80, 1))
        }
        .presentationBackground(.clear)
        .preferredColorScheme(.dark)
    }
}

private struct ZoomableChatImage: UIViewRepresentable {
    let image: UIImage

    let onDrag: (CGFloat) -> Void
    let onRelease: (Bool) -> Void

    func makeUIView(context: Context) -> ChatImageScrollView {
        ChatImageScrollView(image: image)
    }

    func updateUIView(_ view: ChatImageScrollView, context: Context) {
        view.onDrag = onDrag
        view.onRelease = onRelease
        view.display(image)
    }
}

final class ChatImageScrollView: UIScrollView, UIScrollViewDelegate {
    var onDrag: ((CGFloat) -> Void)?
    var onRelease: ((Bool) -> Void)?
    private let closePan = UIPanGestureRecognizer()
    private let photo = UIImageView()
    private var viewport = CGSize.zero

    init(image: UIImage) {
        super.init(frame: .zero)
        delegate = self
        contentInsetAdjustmentBehavior = .never
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        maximumZoomScale = 8
        photo.contentMode = .scaleAspectFit
        addSubview(photo)
        let tap = UITapGestureRecognizer(target: self, action: #selector(doubleTapped(_:)))
        tap.numberOfTapsRequired = 2
        addGestureRecognizer(tap)
        closePan.maximumNumberOfTouches = 1
        closePan.addTarget(self, action: #selector(dragToClose(_:)))
        addGestureRecognizer(closePan)
        panGestureRecognizer.require(toFail: closePan)
        display(image)
    }

    required init?(coder: NSCoder) { fatalError("Use init(image:)") }

    func display(_ image: UIImage) {
        guard photo.image !== image else { return }
        photo.image = image
        viewport = .zero
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let size = photo.image?.size, size.width > 0, size.height > 0,
              bounds.width > 0, bounds.height > 0 else { return }

        // 只有换图或视口变化时重新适配，聊天状态刷新不能重置手势缩放。
        if viewport != bounds.size {
            viewport = bounds.size
            zoomScale = minimumZoomScale
            let fit = min(viewport.width / size.width, viewport.height / size.height)
            let fitted = CGSize(width: size.width * fit, height: size.height * fit)
            photo.frame = CGRect(origin: .zero, size: fitted)
            contentSize = fitted
            contentOffset = .zero
        }
        photo.center = CGPoint(x: max(bounds.width, contentSize.width) / 2,
                               y: max(bounds.height, contentSize.height) / 2)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { photo }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === closePan {
            let v = closePan.velocity(in: window)
            return !isZooming && !isZoomBouncing && zoomScale <= minimumZoomScale + 0.01
                && v.y > abs(v.x)
        }
        return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }

    @objc private func dragToClose(_ gesture: UIPanGestureRecognizer) {
        let distance = max(0, gesture.translation(in: window).y)
        switch gesture.state {
        case .began, .changed:
            onDrag?(distance)
        case .ended:
            let speed = gesture.velocity(in: window).y
            let farEnough = distance >= min(120, bounds.height * 0.16)
            let flick = distance > 30 && speed > 850
            onRelease?((farEnough || flick) && speed > -300 && zoomScale <= minimumZoomScale + 0.01)
        case .cancelled, .failed:
            onRelease?(false)
        default:
            break
        }
    }

    @objc private func doubleTapped(_ tap: UITapGestureRecognizer) {
        if zoomScale > minimumZoomScale + 0.01 {
            setZoomScale(minimumZoomScale, animated: true)
            return
        }
        let point = tap.location(in: photo)
        guard photo.bounds.contains(point) else { return }
        let target = min(maximumZoomScale, max(2.5, bounds.width / photo.bounds.width))
        let width = bounds.width / target
        let height = bounds.height / target
        zoom(to: CGRect(x: point.x - width / 2, y: point.y - height / 2,
                        width: width, height: height), animated: true)
    }
}

extension View {
    func chatImageSaveMenu(data: Data?) -> some View {
        modifier(ChatImageSaveMenu(data: data))
    }
}

private struct ChatImageSaveMenu: ViewModifier {
    let data: Data?
    @Environment(\.openURL) private var openURL
    @State private var saving = false
    @State private var saved = false
    @State private var permissionDenied = false
    @State private var failure: String?

    func body(content: Content) -> some View {
        content
            .contextMenu {
                if let data {
                    Button {
                        guard !saving else { return }
                        saving = true
                        Task { await save(data) }
                    } label: {
                        Label("保存到相册", systemImage: "square.and.arrow.down")
                    }
                    .disabled(saving)
                }
            }
            .overlay(alignment: .bottom) {
                if saved {
                    Label("已保存到相册", systemImage: "checkmark.circle.fill")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(.black.opacity(0.75), in: Capsule())
                        .padding(.bottom, 10)
                        .allowsHitTesting(false)
                        .task {
                            try? await Task.sleep(for: .seconds(1.7))
                            saved = false
                        }
                }
            }
            .alert("无法保存图片", isPresented: Binding(
                get: { failure != nil }, set: { if !$0 { failure = nil } }
            )) {
                if permissionDenied, let settings = URL(string: UIApplication.openSettingsURLString) {
                    Button("前往设置") { openURL(settings) }
                }
                Button("知道了", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
    }

    @MainActor
    private func save(_ bytes: Data) async {
        defer { saving = false }
        let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        permissionDenied = access == .denied
        guard access == .authorized || access == .limited else {
            failure = permissionDenied ? "请在系统设置中允许 Telos 添加照片。" : "当前设备限制了向相册添加照片。"
            return
        }
        do {
            // 直接保存原始数据，保留动图和原图质量。
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: bytes, options: nil)
            }
            saved = true
        } catch {
            failure = error.localizedDescription
        }
    }
}
