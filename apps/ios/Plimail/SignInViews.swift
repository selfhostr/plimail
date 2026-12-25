import PlimailKit
import SwiftUI

/// docs/design/mobile/Main.dc.html: the welcome screen, "Scanner le QR code" or "Se connecter avec mes identifiants".
/// No server here: the QR holds it, and the credentials form asks for it.
struct ServerView: View {
    @Environment(AppModel.self) private var model
    @State private var scanning = false
    @State private var scanned: QrPayload?

    var body: some View {
        // Scrolls when the screen is too short for it (landscape, large text); else the buttons sit at the bottom.
        GeometryReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    // The brand block is centred in the room above the buttons, a little above the optical middle.
                    VStack(spacing: 16) {
                        PlimailMark(size: 104, radius: 26)
                        Text("Plimail")
                            .kerning(-0.28)
                            .plimailFont(28, weight: .semibold)
                        Text("Bienvenue")
                            .plimailFont(22, weight: .medium)
                            .foregroundStyle(Color.ink)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .padding(.top, 24)
                    .padding(.bottom, 40)

                    ErrorText(message: model.errorMessage)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.bottom, 16)

                    VStack(spacing: 12) {
                        // Pairing with a signed-in computer: the QR holds the server, no address to type.
                        Button { scanning = true } label: {
                            if model.busy { ProgressView().tint(Color.onPrimary) } else {
                                Label("Scanner le QR code", systemImage: "qrcode.viewfinder")
                            }
                        }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(model.busy)
                        .accessibilityIdentifier("scanQRButton")

                        Button(action: model.showCredentials) {
                            Text("Se connecter avec mes identifiants")
                        }
                        .buttonStyle(SecondaryButtonStyle())
                        .disabled(model.busy)
                        .accessibilityIdentifier("credentialsButton")
                    }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 16)
                .frame(minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        // Once the scanner is gone: the question about a server without encryption could not open over a closing screen.
        .fullScreenCover(
            isPresented: $scanning,
            onDismiss: {
                guard let payload = scanned else { return }
                scanned = nil
                Task { await model.pair(with: payload) }
            }
        ) {
            ScanView(purpose: .pair) { payload in
                scanned = payload
                scanning = false
            }
        }
        .asksForUnencryptedServer()
    }
}

/// "Se connecter avec mes identifiants": the server, then the account. The server is contacted on "Se connecter".
struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var address = ""
    @State private var username = ""
    @State private var password = ""

    var body: some View {
        StepScreen(
            back: String(localized: "Retour"), backAction: model.backToWelcome, title: "Connexion",
            subtitle: ""
        ) {
            FieldBox(label: "Serveur") {
                TextField("", text: $address, prompt: Text(verbatim: "mail.exemple.org").foregroundStyle(Color.ink3))
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.next)
                    .accessibilityIdentifier("serverField")
            }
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
            .disabled(model.busy || address.trimmingCharacters(in: .whitespaces).isEmpty || username.isEmpty || password.isEmpty)
            .accessibilityIdentifier("signInButton")
        }
        .onAppear { if address.isEmpty { address = model.savedAddress } }
        .asksForUnencryptedServer()
    }

    private func signIn() {
        guard !address.trimmingCharacters(in: .whitespaces).isEmpty, !username.isEmpty, !password.isEmpty else { return }
        Task { await model.signIn(address: address, username: username, password: password) }
    }
}

/// Asked before a password or a pairing code goes to a server reached without encryption (`http`, on the local network).
private struct UnencryptedServerQuestion: ViewModifier {
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content.themedConfirmation(
            String(localized: "Cette connexion n'est pas chiffrée"),
            isPresented: Binding(get: { model.unencryptedServer != nil }, set: { if !$0 { model.answerUnencrypted(false) } }),
            message: String(
                localized: "Sur ce réseau, d'autres personnes pourraient lire votre mot de passe et vos mails envoyés à \(model.unencryptedServer ?? "").")
        ) {
            [
                MenuAction(title: String(localized: "Continuer quand même"), role: .destructive, identifier: "continueUnencrypted") {
                    model.answerUnencrypted(true)
                }
            ]
        }
    }
}

extension View {
    fileprivate func asksForUnencryptedServer() -> some View { modifier(UnencryptedServerQuestion()) }
}

struct TOTPView: View {
    @Environment(AppModel.self) private var model
    @State private var code = ""
    @FocusState private var codeFocused: Bool

    var body: some View {
        StepScreen(
            back: String(localized: "Annuler"), backAction: model.cancelTOTP, title: "Double authentification",
            subtitle: model.codeHint.map { String(localized: "Entrez le code envoyé à \($0).") }
                ?? String(localized: "Entrez le code à 6 chiffres de votre application d'authentification.")
        ) {
            FieldBox(label: "Code") {
                TextField("", text: $code)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .plimailFont(20, weight: .medium, digits: true)
                    .focused($codeFocused)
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
        // The keyboard comes up on the code at once, as the step is only that field. Once the password field has
        // gone and its keyboard with it: focused during the switch of screens, the field can lose it again.
        .task {
            do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
            codeFocused = true
        }
    }
}

/// A sign-in step: back, title, fields, the error, and the button at the bottom.
private struct StepScreen<Fields: View, Action: View>: View {
    @Environment(AppModel.self) private var model
    let back: String
    let backAction: () -> Void
    let title: LocalizedStringKey
    let subtitle: String
    @ViewBuilder let fields: Fields
    @ViewBuilder let action: Action

    var body: some View {
        // Scrolls when the screen is too short for it (landscape, the keyboard, large text).
        GeometryReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    // The app's own back button, as in Réglages: the chevron alone, at the screen's edge.
                    IconButton(symbol: "chevron.left", label: back, action: backAction)
                        .accessibilityIdentifier("backButton")
                        .padding(.leading, -24)

                    Text(title)
                        .plimailFont(28, weight: .semibold)
                        .padding(.top, 16)
                    if !subtitle.isEmpty {
                        Text(subtitle)
                            .plimailFont(15)
                            .foregroundStyle(Color.ink2)
                            .padding(.top, 6)
                    }

                    VStack(spacing: 16) { fields }
                        .padding(.top, 32)
                    ErrorText(message: model.errorMessage)
                        .padding(.top, 12)

                    Spacer(minLength: 24)
                    action
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 16)
                .frame(minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
    }
}

/// The server requires a second factor the account does not have: add Plimail to an authenticator, then give
/// its first code. The same token may ask for the secret again, so leaving and coming back is harmless.
struct EnrollmentView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var code = ""
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: model.cancelEnrollment) {
                Label("Annuler", systemImage: "chevron.left").plimailFont(16)
            }
            .foregroundStyle(Color.info)
            .frame(minHeight: 44)
            .padding(.leading, -4)
            .padding(.horizontal, 24)

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text("Activer la double authentification")
                        .plimailFont(28, weight: .semibold)
                    Text(
                        "Ce serveur l'exige pour tous les comptes. Ajoutez Plimail à une application d'authentification, puis entrez le code à 6 chiffres qu'elle affiche."
                    )
                    .plimailFont(15)
                    .foregroundStyle(Color.ink2)
                    .padding(.top, 6)

                    if let setup = model.enrollment {
                        authenticator(setup)
                    } else if model.busy {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 48)
                    } else {
                        Button("Réessayer") { Task { await model.beginEnrollment() } }
                            .buttonStyle(SecondaryButtonStyle())
                            .padding(.top, 32)
                    }
                    ErrorText(message: model.errorMessage).padding(.top, 12)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 16)
            }
            .scrollDismissesKeyboard(.interactively)

            if model.enrollment != nil {
                Button {
                    Task { await model.enable(code: code) }
                } label: {
                    if model.busy { ProgressView().tint(Color.onPrimary) } else { Text("Activer") }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(model.busy || code.filter(\.isNumber).count < 6)
                .padding(.horizontal, 24)
                .padding(.bottom, 16)
                .accessibilityIdentifier("enrollButton")
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .task { await model.beginEnrollment() }
    }

    @ViewBuilder
    private func authenticator(_ setup: TotpEnrollment) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            if let link = setup.otpauthURL {
                // iOS offers "Ajouter aux mots de passe" next to the installed authenticators.
                Button {
                    openURL(link)
                } label: {
                    Label("Ouvrir dans l'app d'authentification", systemImage: "arrow.up.forward.app")
                }
                .buttonStyle(PrimaryButtonStyle())
                .accessibilityIdentifier("openAuthenticatorButton")
            }

            VStack(alignment: .leading, spacing: 8) {
                Text("Ou saisissez cette clé dans l'application")
                    .plimailFont(13)
                    .foregroundStyle(Color.ink2)
                HStack(spacing: 12) {
                    Text(setup.groupedSecret)
                        .plimailFont(17, weight: .medium, design: .monospaced)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("enrollmentSecret")
                        .hiddenWhileCaptured()
                    Button {
                        Clipboard.copy(setup.secret)
                        copied = true
                    } label: {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .plimailFont(18)
                            .frame(width: 44, height: 44)
                    }
                    .foregroundStyle(Color.info)
                    .accessibilityLabel("Copier la clé")
                }
                .padding(.leading, 16)
                .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.line, lineWidth: 1))
            }

            if let data = setup.qrImageData, let image = UIImage(data: data) {
                Image(uiImage: image)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 180, height: 180)
                    .padding(10)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 12))
                    .frame(maxWidth: .infinity)
                    .accessibilityLabel("QR code de la clé")
                    .hiddenWhileCaptured()
            }

            FieldBox(label: "Code") {
                TextField("", text: $code)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .plimailFont(20, weight: .medium, digits: true)
                    .accessibilityIdentifier("enrollmentCodeField")
            }
        }
        .padding(.top, 28)
    }
}

/// The ten codes that replace the authenticator if the phone is lost. The server shows them once: the mail
/// opens only after "Je les ai notés".
struct RecoveryCodesView: View {
    @Environment(AppModel.self) private var model
    @State private var copied = false

    private var text: String { model.recoveryCodes.joined(separator: "\n") }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Image(systemName: "checkmark.shield")
                        .plimailFont(34)
                        .foregroundStyle(Color.info)
                        .padding(.top, 40)
                    Text("Codes de secours")
                        .plimailFont(28, weight: .semibold)
                        .padding(.top, 16)
                    Text(
                        "La double authentification est activée. Gardez ces codes en lieu sûr : chacun sert une fois si vous perdez l'accès à votre application d'authentification. Ils ne seront plus affichés."
                    )
                    .plimailFont(15)
                    .foregroundStyle(Color.ink2)
                    .padding(.top, 6)

                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(model.recoveryCodes, id: \.self) { code in
                            Text(code)
                                .plimailFont(17, weight: .medium, design: .monospaced)
                                .textSelection(.enabled)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
                    .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.line, lineWidth: 1))
                    .accessibilityIdentifier("recoveryCodes")
                    .hiddenWhileCaptured()
                    .padding(.top, 28)

                    HStack(spacing: 12) {
                        Button {
                            Clipboard.copy(text)
                            copied = true
                        } label: {
                            Label(copied ? String(localized: "Copié") : String(localized: "Copier"), systemImage: copied ? "checkmark" : "doc.on.doc")
                        }
                        .buttonStyle(SecondaryButtonStyle())
                        ShareLink(item: text) {
                            Label("Partager", systemImage: "square.and.arrow.up")
                        }
                        .buttonStyle(SecondaryButtonStyle())
                    }
                    .padding(.top, 16)
                }
                .padding(.horizontal, 24)
            }

            Button {
                Task { await model.acknowledgeRecoveryCodes() }
            } label: {
                if model.busy { ProgressView().tint(Color.onPrimary) } else { Text("Je les ai notés") }
            }
            .buttonStyle(PrimaryButtonStyle())
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
            .accessibilityIdentifier("recoveryAcknowledgeButton")
        }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
    }
}

@MainActor enum Clipboard {
    /// Secrets stay on this phone (no Universal Clipboard) and leave the pasteboard after two minutes, or `seconds`.
    static func copy(_ text: String, for seconds: TimeInterval = 120) {
        UIPasteboard.general.setItems(
            [[UIPasteboard.typeAutomatic: text]],
            options: [.localOnly: true, .expirationDate: Date(timeIntervalSinceNow: seconds)])
    }
}
