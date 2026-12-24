import LocalAuthentication
import PlimailKit
import SwiftUI

/// docs/design/mobile/Lock.dc.html: the account's PIN when the app comes back after the account's delay, checked
/// by the server (`auth.unlock`: five wrong ones sign this device out), or Face ID / Touch ID on this device.
/// A PIN has 4 to 6 digits, and the server says how many (`lockPinLength`): that many boxes, and the last digit
/// sends it by itself, as on the web. While the length is unknown (a PIN set before the server counted them, until
/// its next unlock) "OK" sends a shorter PIN, so that it never burns a try at its fourth digit, and the sixth digit
/// sends it by itself.
///
/// With Face ID or Touch ID, the request opens by itself once the app is active (iOS cancels one made while it is
/// inactive), at a launch as on a return. Once per stay in the foreground: cancelled, it leaves the button and the
/// PIN, and the system's own sheet making the app inactive then active again does not bring it back.
struct LockView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    let user: User
    @State private var pin = ""
    @State private var message: String?
    @State private var checking = false
    @State private var biometry: LABiometryType = .none
    /// A Face ID / Touch ID request is open: never two at once.
    @State private var authenticating = false
    /// The automatic request was made since the app came to the foreground.
    @State private var prompted = false

    private let keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9"]

    /// The PIN's length when the server knows it.
    private var length: Int? { model.lockSettings?.pinLength }
    private var maxDigits: Int { length ?? 6 }
    /// "OK": for a PIN of unknown length, or to send again a full PIN the server could not check (offline).
    private var canSubmit: Bool { pin.count >= 4 && !checking && (length == nil || pin.count == length) }

    var body: some View {
        VStack(spacing: 0) {
            InitialAvatar(initial: String(user.name.prefix(1)).uppercased(), size: 56, background: .lineStrong)
            Text("Plimail est verrouillé")
                .plimailFont(20, weight: .semibold)
                .padding(.top, 16)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("lockTitle")
            Text(message ?? String(localized: "Saisissez votre code PIN"))
                .plimailFont(14)
                .foregroundStyle(message == nil ? Color.ink2 : Color.warningInk)
                .padding(.top, 6)
                .accessibilityIdentifier("lockMessage")
            boxes.padding(.top, 36)
            Button(String(localized: "OK")) { Task { await submit() } }
                .plimailFont(16, weight: .semibold)
                .foregroundStyle(Color.info)
                .frame(minWidth: 44, minHeight: 44)
                .opacity(canSubmit ? 1 : 0)
                .disabled(!canSubmit)
                .accessibilityIdentifier("lockSubmit")
                .padding(.vertical, 8)
            keypad
            Spacer(minLength: 16)
            Button(String(localized: "Se déconnecter")) { Task { await model.signOut() } }
                .plimailFont(14)
                .foregroundStyle(Color.ink2)
                .frame(minHeight: 44)
        }
        .padding(.horizontal, 40)
        .padding(.top, 72)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .task {
            let context = LAContext()
            if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) {
                biometry = context.biometryType
            }
            await promptBiometrics()
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active: Task { await promptBiometrics() }
            case .background: prompted = false
            default: break
            }
        }
    }

    /// One box per digit: the PIN's length when known, else at least four and one more per digit typed.
    private var boxes: some View {
        HStack(spacing: 10) {
            ForEach(0..<(length ?? max(4, pin.count)), id: \.self) { index in
                RoundedRectangle(cornerRadius: 10)
                    .stroke(index == pin.count ? Color.info : Color.connector, lineWidth: 2)
                    .frame(width: 36, height: 44)
                    .overlay {
                        if index < pin.count { Circle().fill(Color.ink).frame(width: 12, height: 12) }
                    }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            length.map { String(localized: "\(pin.count) chiffres saisis sur \($0)") }
                ?? String(localized: "\(pin.count) chiffres saisis"))
    }

    private var keypad: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 28), count: 3), spacing: 16) {
            ForEach(keys, id: \.self) { key in
                KeyButton(text: key) { type(key) }
            }
            if biometry == .none {
                Color.clear.frame(height: 72)
            } else {
                Button { Task { await unlockWithBiometrics() } } label: {
                    Image(systemName: biometry == .faceID ? "faceid" : "touchid").plimailFont(26)
                        .frame(maxWidth: .infinity, minHeight: 72)
                }
                .foregroundStyle(Color.ink2)
                .accessibilityLabel(biometry == .faceID ? "Face ID" : "Touch ID")
            }
            KeyButton(text: "0") { type("0") }
            Button {
                if !pin.isEmpty { pin.removeLast() }
            } label: {
                Image(systemName: "delete.left").plimailFont(22)
                    .frame(maxWidth: .infinity, minHeight: 72)
            }
            .foregroundStyle(Color.ink2)
            .accessibilityLabel("Effacer")
        }
        .disabled(checking)
    }

    private func type(_ digit: String) {
        guard pin.count < maxDigits, !checking else { return }
        message = nil
        pin += digit
        if pin.count == maxDigits { Task { await submit() } }
    }

    private func submit() async {
        guard !checking, pin.count >= 4 else { return }
        checking = true
        defer { checking = false }
        switch await model.unlock(pin: pin) {
        case .wrongPin?:
            pin = ""
            message = String(localized: "Code PIN incorrect.")
        case .unlocked?, .signedOut?:
            pin = ""
        case nil:
            message = model.errorMessage ?? String(localized: "Le serveur ne répond pas. Réessayez.")
        }
    }

    /// The automatic request: only while active, once per stay in the foreground, and not over one already open.
    private func promptBiometrics() async {
        guard scenePhase == .active, biometry != .none, !prompted, !authenticating, !checking else { return }
        prompted = true
        await unlockWithBiometrics()
    }

    private func unlockWithBiometrics() async {
        guard !authenticating else { return }
        authenticating = true
        defer { authenticating = false }
        let context = LAContext()
        let reason = String(localized: "Déverrouiller Plimail")
        if (try? await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)) == true {
            model.unlockWithBiometrics()
        }
    }
}

/// A key that shows no press, for a screen that others see.
private struct QuietKeyStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}

private struct KeyButton: View {
    let text: String
    let action: () -> Void
    @Environment(\.isSceneCaptured) private var isCaptured

    var body: some View {
        if isCaptured || UITestCapture.on {
            key.buttonStyle(QuietKeyStyle()).accessibilityValue(UITestCapture.on ? "quiet" : "")
        } else {
            key
        }
    }

    private var key: some View {
        Button(action: action) {
            Text(text).plimailFont(26, weight: .medium)
                .frame(maxWidth: .infinity, minHeight: 72)
                .background(Color.surface2, in: Capsule())
        }
        .foregroundStyle(Color.ink)
        .accessibilityIdentifier("key-\(text)")
    }
}

/// What the app switcher shows of a locked account: nothing of the mail.
struct PrivacyCover: View {
    var body: some View {
        PlimailMark()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.canvas.ignoresSafeArea())
    }
}

#Preview("Verrouillage") {
    LockView(user: SampleData.preview.user).previewEnvironment()
}
