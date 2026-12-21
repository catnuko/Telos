import AVFoundation
import SwiftUI
import UIKit

// MARK: - Pairing & Onboarding Screen

struct ConnectScreen: View {
    @Bindable var store: TelosStore
    @State private var addressInput: String = ""
    @State private var errorMessage: String?
    @State private var showScanner: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 16) {
                        Image("MascotAvatar")
                            .resizable()
                            .scaledToFill()
                            .frame(width: 64, height: 64)
                            .clipShape(Circle())
                            .overlay(Circle().strokeBorder(Color.accentColor.opacity(0.25), lineWidth: 1))
                            .shadow(color: .blue.opacity(0.16), radius: 8, y: 4)

                        VStack(alignment: .leading, spacing: 5) {
                            Text("Telos 原生客户端")
                                .font(.title3.weight(.bold))
                            Text("扫码一次自动记忆全部通道：\n局域网 → Tailscale → 公网隧道 → 远程中继")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.vertical, 6)
                }

                Section("快速配对") {
                    Button {
                        showScanner = true
                    } label: {
                        Label("扫描电脑端配对二维码（推荐）", systemImage: "qrcode.viewfinder")
                            .font(.body.weight(.semibold))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 4)
                    }
                    .disabled(store.isConnecting)
                }

                Section("手动输入服务端地址") {
                    TextField("http://192.168.1.12:8787 或 https://...", text: $addressInput, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.subheadline.monospaced())

                    if let errorMessage {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }

                    Button {
                        Task {
                            errorMessage = await store.connectWithScanOrInput(addressInput)
                        }
                    } label: {
                        HStack {
                            Spacer()
                            if store.isConnecting {
                                ProgressView()
                                    .padding(.trailing, 8)
                            }
                            Text(store.isConnecting ? "正在探测最佳通道…" : "连接电脑端 Telos")
                                .fontWeight(.semibold)
                            Spacer()
                        }
                    }
                    .disabled(store.isConnecting || addressInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                if !store.savedRoutes.isEmpty {
                    Section("历史记忆通道（点按直连）") {
                        ForEach(store.savedRoutes.sorted { ($0.tierRank, $0.priority) < ($1.tierRank, $1.priority) }) { route in
                            Button {
                                Task {
                                    errorMessage = await store.connectWithScanOrInput(route.url)
                                }
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(route.label)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                        Text(route.url)
                                            .font(.caption.monospaced())
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "arrow.up.right.circle")
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .disabled(store.isConnecting)
                        }
                    }
                }
            }
            .navigationTitle("连接 Telos")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                if addressInput.isEmpty {
                    addressInput = store.activeOrigin.isEmpty ? TelosURLPolicy.defaultAddress : store.activeOrigin
                }
            }
            .sheet(isPresented: $showScanner) {
                QRScannerSheet { scanned in
                    showScanner = false
                    Task {
                        errorMessage = await store.connectWithScanOrInput(scanned)
                    }
                }
            }
        }
    }
}

// MARK: - Passcode Unlock Sheet

struct PasscodeUnlockSheet: View {
    @Bindable var store: TelosStore
    @State private var passcode: String = ""
    @State private var errorText: String?
    @State private var busy: Bool = false
    @State private var showScanner: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Label("需要验证访问口令", systemImage: "lock.shield.fill")
                            .font(.headline)
                            .foregroundStyle(.primary)
                        Text(store.authLockMessage ?? "请输入电脑端设置的访问口令，或重新扫描电脑端配对二维码获取设备凭证。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        if !store.activeOrigin.isEmpty {
                            Text(store.activeOrigin)
                                .font(.caption2.monospaced())
                                .foregroundStyle(.tertiary)
                        }
                    }
                    .padding(.vertical, 4)
                }

                Section("访问口令") {
                    SecureField("输入电脑端访问口令", text: $passcode)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()

                    if let errorText {
                        Text(errorText)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }

                    Button {
                        Task {
                            busy = true
                            errorText = await store.unlockWithPasscode(passcode)
                            busy = false
                        }
                    } label: {
                        HStack {
                            Spacer()
                            if busy { ProgressView().padding(.trailing, 6) }
                            Text("解锁并连接")
                                .fontWeight(.semibold)
                            Spacer()
                        }
                    }
                    .disabled(busy || passcode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                Section("其他方式") {
                    Button {
                        showScanner = true
                    } label: {
                        Label("重新扫描电脑端配对二维码", systemImage: "qrcode.viewfinder")
                    }

                    Button(role: .destructive) {
                        store.disconnectHost()
                    } label: {
                        Label("切换或断开当前电脑", systemImage: "xmark.circle")
                    }
                }
            }
            .navigationTitle("身份验证")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(true)
            .sheet(isPresented: $showScanner) {
                QRScannerSheet { scanned in
                    showScanner = false
                    Task {
                        errorText = await store.connectWithScanOrInput(scanned)
                    }
                }
            }
        }
    }
}

// MARK: - Native AVFoundation QR Code Scanner

struct QRScannerSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onScan: (String) -> Void
    @State private var cameraError: String?

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()

                QRScannerRepresentable(onScan: onScan, onError: { err in
                    cameraError = err
                })
                .ignoresSafeArea()

                if let cameraError {
                    VStack(spacing: 14) {
                        Image(systemName: "camera.metering.unknown")
                            .font(.system(size: 42))
                            .foregroundStyle(.white.opacity(0.85))
                        Text(cameraError)
                            .font(.subheadline)
                            .foregroundStyle(.white)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 28)
                    }
                } else {
                    VStack(spacing: 20) {
                        RoundedRectangle(cornerRadius: 24, style: .continuous)
                            .strokeBorder(.white.opacity(0.85), lineWidth: 2.5)
                            .frame(width: 248, height: 248)
                            .shadow(color: .black.opacity(0.45), radius: 12)
                        Text("对准电脑端 Telos「设置 → 移动端连接」的二维码")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 9)
                            .telosGlassCapsule(interactive: false)
                    }
                }
            }
            .navigationTitle("扫码配对")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                        .foregroundStyle(.white)
                }
            }
        }
    }
}

private struct QRScannerRepresentable: UIViewControllerRepresentable {
    let onScan: (String) -> Void
    let onError: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerVC {
        let vc = ScannerVC()
        vc.onScan = onScan
        vc.onError = onError
        return vc
    }

    func updateUIViewController(_ uiViewController: ScannerVC, context: Context) {}

    final class ScannerVC: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var onScan: ((String) -> Void)?
        var onError: ((String) -> Void)?
        private let session = AVCaptureSession()
        private var previewLayer: AVCaptureVideoPreviewLayer?
        private var didEmit = false

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            switch AVCaptureDevice.authorizationStatus(for: .video) {
            case .authorized:
                setupSession()
            case .notDetermined:
                AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                    DispatchQueue.main.async {
                        if granted {
                            self?.setupSession()
                        } else {
                            self?.onError?("请在系统设置中允许 Telos 使用相机以扫描配对二维码。")
                        }
                    }
                }
            default:
                onError?("相机权限未开启，请在系统「设置 → 隐私与安全性 → 相机」中开启。")
            }
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            previewLayer?.frame = view.bounds
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            if session.isRunning {
                DispatchQueue.global(qos: .userInitiated).async { [session] in
                    session.stopRunning()
                }
            }
        }

        private func setupSession() {
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input) else {
                onError?("当前设备没有可用的后置摄像头（模拟器请直接在上一页手动输入地址）。")
                return
            }
            session.addInput(input)

            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else {
                onError?("无法初始化二维码识别模块。")
                return
            }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            if output.availableMetadataObjectTypes.contains(.qr) {
                output.metadataObjectTypes = [.qr]
            }

            let preview = AVCaptureVideoPreviewLayer(session: session)
            preview.videoGravity = .resizeAspectFill
            preview.frame = view.bounds
            view.layer.addSublayer(preview)
            previewLayer = preview

            DispatchQueue.global(qos: .userInitiated).async { [session] in
                session.startRunning()
            }
        }

        func metadataOutput(
            _ output: AVCaptureMetadataOutput,
            didOutput metadataObjects: [AVMetadataObject],
            from connection: AVCaptureConnection
        ) {
            guard !didEmit,
                  let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
                  obj.type == .qr,
                  let value = obj.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !value.isEmpty else {
                return
            }
            didEmit = true
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            session.stopRunning()
            onScan?(value)
        }
    }
}

// MARK: - Camera Photo Capture Sheet

struct CameraCapturePicker: UIViewControllerRepresentable {
    @Environment(\.dismiss) private var dismiss
    let onImagePicked: (UIImage) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let parent: CameraCapturePicker
        init(parent: CameraCapturePicker) { self.parent = parent }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            if let img = info[.originalImage] as? UIImage {
                parent.onImagePicked(img)
            }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            parent.dismiss()
        }
    }
}
