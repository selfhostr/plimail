import SwiftUI

struct ServerView: View {
    @Environment(AppModel.self) private var model
    @State private var address = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("mail.exemple.org", text: $address)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.continue)
                        .onSubmit(connect)
                        .accessibilityIdentifier("serverField")
                } header: {
                    Text("URL du serveur")
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("L'adresse de votre Plimail, la même que dans le navigateur.")
                        ErrorFooter(message: model.errorMessage)
                    }
                }
                Section {
                    SubmitButton(title: "Continuer", busy: model.busy, action: connect)
                        .disabled(address.trimmingCharacters(in: .whitespaces).isEmpty)
                        .accessibilityIdentifier("continueButton")
                }
            }
            .navigationTitle("Plimail")
        }
    }

    private func connect() {
        Task { await model.connect(to: address) }
    }
}

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var username = ""
    @State private var password = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Identifiant", text: $username)
                        .textContentType(.username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("usernameField")
                    SecureField("Mot de passe", text: $password)
                        .textContentType(.password)
                        .submitLabel(.go)
                        .onSubmit(signIn)
                        .accessibilityIdentifier("passwordField")
                } header: {
                    Text(model.serverHost)
                } footer: {
                    ErrorFooter(message: model.errorMessage)
                }
                Section {
                    SubmitButton(title: "Se connecter", busy: model.busy, action: signIn)
                        .disabled(username.isEmpty || password.isEmpty)
                        .accessibilityIdentifier("signInButton")
                }
                Section {
                    // Pairing with a signed-in computer (#49): enabled once the API issues device tokens.
                    Button {} label: {
                        Label("Scanner un QR code", systemImage: "qrcode.viewfinder")
                    }
                    .disabled(true)
                    .accessibilityIdentifier("scanQRButton")
                } footer: {
                    Text("Bientôt : connectez ce téléphone depuis Plimail sur ordinateur, sans taper de mot de passe.")
                }
                Section {
                    Button("Changer de serveur", action: model.changeServer)
                        .accessibilityIdentifier("changeServerButton")
                }
            }
            .navigationTitle("Connexion")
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
        NavigationStack {
            Form {
                Section {
                    TextField("123456", text: $code)
                        .keyboardType(.numberPad)
                        .textContentType(.oneTimeCode)
                        .font(.title2.monospacedDigit())
                        .accessibilityIdentifier("totpField")
                } header: {
                    Text("Code de vérification")
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Le code à 6 chiffres de votre application d'authentification.")
                        ErrorFooter(message: model.errorMessage)
                    }
                }
                Section {
                    SubmitButton(title: "Vérifier", busy: model.busy) {
                        Task { await model.verify(code: code) }
                    }
                    .disabled(code.filter(\.isNumber).count < 6)
                    .accessibilityIdentifier("verifyButton")
                }
            }
            .navigationTitle("Double authentification")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler", action: model.cancelTOTP)
                }
            }
        }
    }
}
