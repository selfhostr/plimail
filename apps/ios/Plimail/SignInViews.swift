import SwiftUI

/// docs/design/mobile/Main.dc.html: the server, then "Scanner un QR code" or "Identifiant et mot de passe".
struct ServerView: View {
    @Environment(AppModel.self) private var model
    @State private var address = ""
    @State private var scanning = false
    @FocusState private var editing: Bool

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 16) {
                PlimailMark()
                Text("Plimail")
                    .font(.system(size: 28, weight: .semibold))
                    .kerning(-0.28)
                Text("Connectez-vous à votre serveur Plimail.")
                    .font(.system(size: 15))
                    .foregroundStyle(Color.ink2)
                    .multilineTextAlignment(.center)
            }
            .padding(.top, 40)

            FieldBox(label: "Serveur") {
                TextField("", text: $address, prompt: Text(verbatim: "mail.exemple.org").foregroundStyle(Color.ink3))
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.continue)
                    .onSubmit(connect)
                    .focused($editing)
                    .accessibilityIdentifier("serverField")
            }
            .padding(.top, 48)

            ErrorText(message: model.errorMessage)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 12)

            Spacer(minLength: 24)

            VStack(spacing: 12) {
                // Pairing with a signed-in computer: the QR holds the server, no address to type.
                Button { scanning = true } label: {
                    Label("Scanner un QR code", systemImage: "qrcode.viewfinder")
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(model.busy)
                .accessibilityIdentifier("scanQRButton")

                Button(action: connect) {
                    if model.busy { ProgressView().tint(Color.ink) } else { Text("Identifiant et mot de passe") }
                }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(model.busy || address.trimmingCharacters(in: .whitespaces).isEmpty)
                .accessibilityIdentifier("credentialsButton")

                Text("Le QR code s'affiche dans Plimail sur ordinateur :\nRéglages › Sécurité › Appareils.")
                    .font(.system(size: 13))
                    .lineSpacing(3)
                    .foregroundStyle(Color.ink2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
            }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 16)
        .contentShape(Rectangle())
        .onTapGesture { editing = false }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .onAppear { address = model.savedAddress }
        .fullScreenCover(isPresented: $scanning) {
            ScanView(purpose: .pair) { payload in
                scanning = false
                Task { await model.pair(with: payload) }
            }
        }
    }

    private func connect() {
        Task { await model.connect(to: address) }
    }
}

/// The step after "Identifiant et mot de passe", in the same style.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var username = ""
    @State private var password = ""

    var body: some View {
        StepScreen(
            back: "Serveur", backAction: model.backToServer, title: "Connexion", subtitle: model.serverHost
        ) {
            FieldBox(label: "Identifiant") {
                TextField("", text: $username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("usernameField")
            }
            FieldBox(label: "Mot de passe") {
                SecureField("", text: $password)
                    .textContentType(.password)
                    .submitLabel(.go)
                    .onSubmit(signIn)
                    .accessibilityIdentifier("passwordField")
            }
        } action: {
            Button(action: signIn) {
                if model.busy { ProgressView().tint(Color.onPrimary) } else { Text("Se connecter") }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(model.busy || username.isEmpty || password.isEmpty)
            .accessibilityIdentifier("signInButton")
        }
    }

    private func signIn() {
        guard !username.isEmpty, !password.isEmpty else { return }
        Task { await model.signIn(username: username, password: password) }
    }
}

struct TOTPView: View {
    @Environment(AppModel.self) private var model
    @State private var code = ""

    var body: some View {
        StepScreen(
            back: "Annuler", backAction: model.cancelTOTP, title: "Double authentification",
            subtitle: model.codeHint.map { String(localized: "Entrez le code envoyé à \($0).") }
                ?? String(localized: "Entrez le code à 6 chiffres de votre application d'authentification.")
        ) {
            FieldBox(label: "Code") {
                TextField("", text: $code)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .font(.system(size: 20, weight: .medium).monospacedDigit())
                    .accessibilityIdentifier("totpField")
            }
        } action: {
            Button {
                Task { await model.verify(code: code) }
            } label: {
                if model.busy { ProgressView().tint(Color.onPrimary) } else { Text("Vérifier") }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(model.busy || code.filter(\.isNumber).count < 6)
            .accessibilityIdentifier("verifyButton")
        }
    }
}

/// A sign-in step: back, title, fields, the error, and the button at the bottom.
private struct StepScreen<Fields: View, Action: View>: View {
    @Environment(AppModel.self) private var model
    let back: LocalizedStringKey
    let backAction: () -> Void
    let title: LocalizedStringKey
    let subtitle: String
    @ViewBuilder let fields: Fields
    @ViewBuilder let action: Action

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: backAction) {
                Label(back, systemImage: "chevron.left").font(.system(size: 16))
            }
            .foregroundStyle(Color.info)
            .frame(minHeight: 44)
            .padding(.leading, -4)

            Text(title)
                .font(.system(size: 28, weight: .semibold))
                .padding(.top, 16)
            Text(subtitle)
                .font(.system(size: 15))
                .foregroundStyle(Color.ink2)
                .padding(.top, 6)

            VStack(spacing: 16) { fields }
                .padding(.top, 32)
            ErrorText(message: model.errorMessage)
                .padding(.top, 12)

            Spacer(minLength: 24)
            action
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 16)
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
    }
}
