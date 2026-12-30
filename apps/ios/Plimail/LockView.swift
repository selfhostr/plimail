import LocalAuthentication
import PlimailKit
import SwiftUI

/// the mobile mockup Lock: the account's PIN when the app comes back after the account's delay, checked
/// by the server (`auth.unlock`: five wrong ones sign this device out), or Face ID / Touch ID on this device.
/// A PIN has 4 to 6 digits, and the server says how many (`lockPinLength`): that many boxes, and the last digit
/// sends it by itself, as on the web. While the length is unknown (a PIN set before the server counted them, until
/// its next unlock) "OK" sends a shorter PIN, so that it never burns a try at its fourth digit, and the sixth digit
/// sends it by itself.
///
/// With Face ID or Touch ID, the request opens by itself once the app is active (iOS cancels one made while it is
/// inactive), at a launch as on a return. Once per stay in the foreground: cancelled, it leaves the button and the
/// PIN, and the system's own sheet making the app inactive then active again does not bring it back.
/// A face or a finger added on the phone since the PIN was last accepted does not open the app: the PIN first, once (BiometryGuard).
struct LockView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    let user: User
    @State private var pin = ""
    @State private var message: String?
    @State private var checking = false
    @State private var biometry: LABiometryType = .none
    /// The faces or fingers of the phone are not those of the last accepted PIN.
    @State private var biometryChanged = false
    /// A Face ID / Touch ID request is open: never two at once.
    @State private var authenticating = false
    /// The automatic request was made since the app came to the foreground.
    @State private var prompted = false
    @State private var confirmingSignOut = false

    private let keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9"]

    /// The PIN's length when the server knows it.
    private var length: Int? { model.lockSettings?.pinLength }
    private var maxDigits: Int { length ?? 6 }
    /// "OK": for a PIN of unknown length, or to send again a full PIN the server could not check (offline).
    private var canSubmit: Bool { pin.count >= 4 && !checking && (length == nil || pin.count == length) }

    var body: some View {
        // Scrolls when the screen is too short for the keys (the phone on its side, large text).
        GeometryReader { proxy in
            ScrollView { page.frame(minHeight: proxy.size.height) }
                .scrollBounceBehavior(.basedOnSize)
        }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .task {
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

    private var page: some View {
        VStack(spacing: 0) {
            InitialAvatar(initial: String(user.name.prefix(1)).uppercased(), size: 56, background: .lineStrong)
            Text("Plimail est verrouillé")
                .plimailFont(20, weight: .semibold)
                .padding(.top, 16)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("lockTitle")
            Text(message ?? (biometryChanged ? Self.changedText : String(localized: "Saisissez votre code PIN")))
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
            Button(String(localized: "Se déconnecter")) { confirmingSignOut = true }
                .plimailFont(14)
                .foregroundStyle(Color.ink2)
                .frame(minHeight: 44)
                // An alert goes only by its buttons: they answer.
                .alert(model.leavingLocked ?? "", isPresented: Binding(get: { model.leavingLocked != nil }, set: { _ in })) {
                    Button(KeptMove.leaveAnyway.text, role: .destructive) { model.leaveFromLock(true) }
                    Button("Annuler", role: .cancel) { model.leaveFromLock(false) }
                }
        }
        .padding(.horizontal, 40)
        .padding(.top, 72)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity)
        // The system's alert: the lock screen's window is over that of the themed questions.
        .alert(String(localized: "Se déconnecter de Plimail ?"), isPresented: $confirmingSignOut) {
            Button("Se déconnecter", role: .destructive) { Task { await model.signOut() } }
            Button("Annuler", role: .cancel) {}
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
            length.map { limit in String(localized: "\(pin.count) chiffres saisis sur \(limit)") }
                ?? String(localized: "\(pin.count) chiffres saisis"))
    }

    private var keypad: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 28), count: 3), spacing: 16) {
            ForEach(keys, id: \.self) { key in
                KeyButton(text: key) { type(key) }
            }
            if biometry == .none || biometryChanged {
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
        guard !authenticating else { return }
        guard mayAskBiometry(LAContext()), scenePhase == .active, !prompted, !checking else { return }
        prompted = true
        await unlockWithBiometrics()
    }

    private func unlockWithBiometrics() async {
        guard !authenticating else { return }
        authenticating = true
        defer { authenticating = false }
        let context = LAContext()
        guard mayAskBiometry(context) else { return }
        let reason = String(localized: "Déverrouiller Plimail")
        if (try? await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)) == true {
            // Looked at again: one may have been added meanwhile.
            if mayAskBiometry(LAContext()) { model.unlockWithBiometrics() }
        }
    }

    /// What this phone can ask for now, and whether its faces and fingers are still the known ones.
    private func mayAskBiometry(_ context: LAContext) -> Bool {
        let kind: LABiometryType =
            context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) ? context.biometryType : .none
        let changed = kind != .none && AppModel.biometryGuard.verdict(context.evaluatedPolicyDomainState) == .changed
        biometry = kind
        biometryChanged = changed
        return kind != .none && !changed
    }

    private static var changedText: String {
        String(localized: "Les visages ou les empreintes de cet iPhone ont changé. Saisissez votre code PIN.")
    }
}

/// The faces and fingers this phone knows now, as iOS sums them up; nil when it cannot ask for one.
enum Biometry {
    static func state() -> Data? {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return nil }
        return context.evaluatedPolicyDomainState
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

#Preview("Verrouillage") {
    LockView(user: SampleData.preview.user).previewEnvironment()
}
