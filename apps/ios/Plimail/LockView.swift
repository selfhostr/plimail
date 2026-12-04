import LocalAuthentication
import PlimailKit
import SwiftUI

/// docs/design/mobile/Lock.dc.html: the account's PIN when the app comes back after the account's delay, checked
/// by the server (`auth.unlock`: five wrong ones sign this device out), or Face ID / Touch ID on this device.
/// A PIN has 4 to 6 digits: "OK" sends it, so that a longer PIN never burns a try at its fourth digit.
struct LockView: View {
    @Environment(AppModel.self) private var model
    let user: User
    @State private var pin = ""
    @State private var message: String?
    @State private var checking = false
    @State private var biometry: LABiometryType = .none

    private let keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9"]

    var body: some View {
        VStack(spacing: 0) {
            InitialAvatar(initial: String(user.name.prefix(1)).uppercased(), size: 56, background: .lineStrong)
            Text("Plimail est verrouillé")
                .font(.system(size: 20, weight: .semibold))
                .padding(.top, 16)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("lockTitle")
            Text(message ?? String(localized: "Saisissez votre code PIN"))
                .font(.system(size: 14))
                .foregroundStyle(message == nil ? Color.ink2 : Color.warningInk)
                .padding(.top, 6)
                .accessibilityIdentifier("lockMessage")
            dots.padding(.top, 36)
            Button(String(localized: "OK")) { Task { await submit() } }
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Color.info)
                .frame(minWidth: 44, minHeight: 44)
                .opacity(pin.count >= 4 && !checking ? 1 : 0)
                .disabled(pin.count < 4 || checking)
                .accessibilityIdentifier("lockSubmit")
                .padding(.vertical, 8)
            keypad
            Spacer(minLength: 16)
            Button(String(localized: "Se déconnecter")) { Task { await model.signOut() } }
                .font(.system(size: 14))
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
        }
    }

    private var dots: some View {
        HStack(spacing: 18) {
            ForEach(0..<max(4, pin.count), id: \.self) { index in
                Circle()
                    .fill(index < pin.count ? Color.ink : Color.clear)
                    .overlay { if index >= pin.count { Circle().stroke(Color.connector, lineWidth: 2) } }
                    .frame(width: 14, height: 14)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(String(localized: "\(pin.count) chiffres saisis"))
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
                    Image(systemName: biometry == .faceID ? "faceid" : "touchid").font(.system(size: 26))
                        .frame(maxWidth: .infinity, minHeight: 72)
                }
                .foregroundStyle(Color.ink2)
                .accessibilityLabel(biometry == .faceID ? "Face ID" : "Touch ID")
            }
            KeyButton(text: "0") { type("0") }
            Button {
                if !pin.isEmpty { pin.removeLast() }
            } label: {
                Image(systemName: "delete.left").font(.system(size: 22))
                    .frame(maxWidth: .infinity, minHeight: 72)
            }
            .foregroundStyle(Color.ink2)
            .accessibilityLabel("Effacer")
        }
        .disabled(checking)
    }

    private func type(_ digit: String) {
        guard pin.count < 6 else { return }
        message = nil
        pin += digit
    }

    private func submit() async {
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

    private func unlockWithBiometrics() async {
        let context = LAContext()
        let reason = String(localized: "Déverrouiller Plimail")
        if (try? await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)) == true {
            model.unlockWithBiometrics()
        }
    }
}

private struct KeyButton: View {
    let text: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(text).font(.system(size: 26, weight: .medium))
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
