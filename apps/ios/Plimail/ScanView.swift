import AVFoundation
import PlimailKit
import SwiftUI
import UIKit

/// docs/design/mobile/Scan.dc.html: the camera, the frame to aim with, the torch. It accepts only the QR it is
/// opened for: a browser's pairing code to sign this phone in, or a browser's sign-in request of this server to
/// approve. Anything else says why and keeps scanning.
struct ScanView: View {
    enum Purpose {
        /// Sign this phone in by pairing with a signed-in browser (flow A).
        case pair
        /// Approve a browser's sign-in on `server`, the one this phone is signed in to (flow B).
        case login(server: URL)
    }

    let purpose: Purpose
    let found: (QrPayload) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var scanner = QRScanner()
    @State private var torch = false
    @State private var problem: String?
    @State private var cameraDenied = false
    @State private var done = false

    var body: some View {
        ZStack {
            CameraPreview(session: scanner.session)
                .ignoresSafeArea()
                .accessibilityHidden(true)
            // The camera outside the frame, dimmed.
            Rectangle()
                .fill(Color.canvasDeep.opacity(0.72))
                .mask {
                    Rectangle()
                        .overlay { RoundedRectangle(cornerRadius: 28).frame(width: 264, height: 264).blendMode(.destinationOut) }
                        .compositingGroup()
                }
                .ignoresSafeArea()
                .accessibilityHidden(true)
            VStack(spacing: 0) {
                header
                Spacer()
                ScanFrame()
                Spacer()
                footer
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 32)
        }
        .background(Color.canvasDeep.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .task { await start() }
        .onDisappear { scanner.stop() }
    }

    private var header: some View {
        HStack {
            RoundButton(symbol: "xmark", label: String(localized: "Fermer")) { dismiss() }
                .accessibilityIdentifier("closeScanButton")
            Spacer()
            Text("Scanner").font(.system(size: 17, weight: .semibold))
            Spacer()
            RoundButton(symbol: torch ? "flashlight.on.fill" : "flashlight.off.fill", label: String(localized: "Lampe")) {
                torch.toggle()
                scanner.setTorch(torch)
            }
            .accessibilityValue(torch ? String(localized: "Allumée") : String(localized: "Éteinte"))
        }
    }

    private var footer: some View {
        VStack(spacing: 10) {
            if let problem {
                Text(problem)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Color.warningInk)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityIdentifier("scanProblem")
            }
            if cameraDenied {
                Text("Plimail n'a pas accès à l'appareil photo.")
                    .font(.system(size: 17, weight: .semibold))
                Button("Ouvrir les Réglages") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(Color.info)
                .frame(minHeight: 44)
            } else {
                Text(title)
                    .font(.system(size: 17, weight: .semibold))
                    .multilineTextAlignment(.center)
                Text(hint)
                    .font(.system(size: 14))
                    .lineSpacing(3)
                    .foregroundStyle(Color.ink2)
                    .multilineTextAlignment(.center)
            }
        }
        .padding(.horizontal, 16)
    }

    private var title: String {
        switch purpose {
        case .pair: String(localized: "Visez le QR code affiché par Plimail")
        case .login: String(localized: "Visez le QR code de la page de connexion")
        }
    }

    private var hint: String {
        switch purpose {
        case .pair:
            String(localized: "Sur ordinateur : Réglages › Sécurité › Appareils › Connecter un téléphone.")
        case .login:
            String(localized: "Sur ordinateur : « Se connecter avec le téléphone » sur la page de connexion de Plimail.")
        }
    }

    private func start() async {
        // The UI test has no camera: it passes the QR's text with `-qrPayload`.
        if let text = UserDefaults.standard.string(forKey: "qrPayload") {
            try? await Task.sleep(for: .milliseconds(500))
            handle(text)
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .video) else {
                cameraDenied = true
                return
            }
        default:
            cameraDenied = true
            return
        }
        scanner.onCode = { text in handle(text) }
        scanner.start()
    }

    private func handle(_ text: String) {
        guard !done else { return }
        guard let payload = QrPayload(text) else {
            problem = String(localized: "Ce QR code n'est pas un code de connexion Plimail.")
            return
        }
        switch (purpose, payload) {
        case (.pair, .pair):
            break
        case (.pair, .login):
            problem = String(
                localized: "Ce QR code sert à connecter un ordinateur : scannez-le depuis un téléphone déjà connecté.")
            return
        case (.login, .pair):
            problem = String(localized: "Ce QR code sert à connecter un téléphone, pas un ordinateur.")
            return
        case (.login(let server), .login):
            guard payload.belongs(to: server) else {
                problem = String(localized: "Ce QR code vient d'un autre serveur Plimail.")
                return
            }
        }
        done = true
        scanner.stop()
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        found(payload)
    }
}

/// The corners of the mockup's frame, and the blue line across.
private struct ScanFrame: View {
    var body: some View {
        ZStack {
            ForEach(0..<4, id: \.self) { corner in
                // The top-left corner, turned a quarter at a time about the frame's centre.
                Corner()
                    .stroke(Color.ink, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    .frame(width: 48, height: 48)
                    .frame(width: 264, height: 264, alignment: .topLeading)
                    .rotationEffect(.degrees(Double(corner) * 90))
            }
            Capsule().fill(Color.info).frame(width: 216, height: 2)
        }
        .frame(width: 264, height: 264)
        .accessibilityHidden(true)
    }

    /// The top-left corner: down the left side, round, along the top.
    private struct Corner: Shape {
        func path(in rect: CGRect) -> Path {
            var path = Path()
            path.move(to: CGPoint(x: rect.minX + 2, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.minX + 2, y: rect.minY + 28))
            path.addQuadCurve(to: CGPoint(x: rect.minX + 28, y: rect.minY + 2), control: CGPoint(x: rect.minX + 2, y: rect.minY + 2))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + 2))
            return path
        }
    }
}

private struct RoundButton: View {
    let symbol: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 17, weight: .medium))
                .frame(width: 44, height: 44)
                .background(Color.surface2, in: Circle())
        }
        .foregroundStyle(Color.ink)
        .accessibilityLabel(label)
    }
}

/// The camera's picture, full screen.
private struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.previewLayer.session = session
        view.previewLayer.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {}

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }
}

/// The capture session, run on its own queue (starting it blocks), with QR codes handed to the main actor.
final class QRScanner: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
    let session = AVCaptureSession()
    /// Set and called on the main actor.
    var onCode: (@MainActor (String) -> Void)?
    private let queue = DispatchQueue(label: "plimail.scanner")
    private var configured = false

    func start() {
        queue.async { [self] in
            if !configured { configure() }
            if !session.isRunning { session.startRunning() }
        }
    }

    func stop() {
        queue.async { [self] in
            if session.isRunning { session.stopRunning() }
            setTorchNow(false)
        }
    }

    func setTorch(_ on: Bool) {
        queue.async { [self] in setTorchNow(on) }
    }

    private func setTorchNow(_ on: Bool) {
        guard let device = AVCaptureDevice.default(for: .video), device.hasTorch,
            (try? device.lockForConfiguration()) != nil
        else { return }
        device.torchMode = on ? .on : .off
        device.unlockForConfiguration()
    }

    private func configure() {
        configured = true
        guard let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device),
            session.canAddInput(input)
        else { return }
        session.beginConfiguration()
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        if session.canAddOutput(output) {
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]
        }
        session.commitConfiguration()
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection
    ) {
        guard let text = metadataObjects.compactMap({ ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }).first
        else { return }
        // The delegate queue is the main queue.
        MainActor.assumeIsolated { onCode?(text) }
    }
}

#Preview("Scanner") {
    ScanView(purpose: .pair) { _ in }
}
