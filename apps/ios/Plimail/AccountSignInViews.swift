import PlimailKit
import SwiftUI
import UIKit

// Adding a mail account, address first, and signing one in again. The server says what follows the address
// (`DiscoveredServers.route`): a code to type at Microsoft, Gmail's two steps, the usual form, or a sentence that says who
// can do it. The code and the passwords stay in memory: no log, no saved state, and a cover for the app switcher's picture.

/// « Ajouter un compte » (`account` nil), or « Se reconnecter » of an account connected through its provider.
struct AccountSignInFlow: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let account: AccountDetails?
    /// The sign-in of `account` is good, its mailbox alone was refused (IMAP off at Outlook.com).
    var mailboxOnly = false
    let saved: () async -> Void

    private enum Step {
        case address
        case code
        case form(DiscoveredServers?)
        case told(String)
    }
    @State private var step = Step.address
    @State private var email = ""
    @State private var busy = false
    @State private var failure: String?
    /// The server found nothing for the address: its servers can be typed.
    @State private var canType = false

    private var address: String { account?.email ?? AccountAddress.typed(email) }
    private var title: String { account == nil ? String(localized: "Nouveau compte") : String(localized: "Se reconnecter") }

    var body: some View {
        content.hiddenInAppSwitcher()
    }

    @ViewBuilder
    private var content: some View {
        switch step {
        case .address: addressPage
        case .code:
            CodeSignInView(
                service: store.client.codeSignIn, email: address, accountId: account?.id, mailboxOnly: mailboxOnly, title: title,
                linked: { Task { await saved() } },
                done: {
                    await saved()
                    dismiss()
                })
        case .form(let found):
            AccountFormView(account: nil, found: found, email: address, changeAddress: { changeAddress() }, saved: saved)
        case .told(let sentence): toldPage(sentence)
        }
    }

    private var addressPage: some View {
        FormPage(title: title) {
            if let account {
                Section {
                    LabeledContent("Adresse", value: account.email)
                    if busy { ProgressView().tint(Color.ink2) }
                }
            } else {
                Section {
                    TextField("Adresse e-mail", text: $email)
                        .textContentType(.emailAddress)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.continue)
                        // The answer is about the address that was sent.
                        .disabled(busy)
                        .onSubmit { Task { await look() } }
                        .accessibilityIdentifier("newAccountEmail")
                } footer: {
                    Text("Plimail reconnaît votre fournisseur et vous guide.")
                }
            }
            if let failure { Section { ErrorText(message: failure) } }
            Section {
                Button(account == nil ? String(localized: "Continuer") : String(localized: "Réessayer")) { Task { await look() } }
                    .disabled(busy || !address.contains("@"))
                    .accessibilityIdentifier("continueAccount")
                if canType {
                    Button("Saisir les serveurs à la main") { step = .form(nil) }
                        .disabled(busy)
                        .accessibilityIdentifier("typeServers")
                }
            }
        }
        .tint(Color.ink)
        .task { if account != nil { await look() } }
    }

    private func toldPage(_ sentence: String) -> some View {
        FormPage(title: title) {
            Section {
                Text(sentence).plimailFont(16).foregroundStyle(Color.ink)
                    .accessibilityIdentifier("signInSentence")
            }
            Section {
                if account == nil {
                    Button("Changer d'adresse") { changeAddress() }.accessibilityIdentifier("changeAddress")
                } else {
                    Button("Fermer") { dismiss() }.accessibilityIdentifier("closeSignIn")
                }
            }
        }
        .tint(Color.ink)
    }

    private func changeAddress() {
        failure = nil
        canType = false
        step = .address
    }

    private func look() async {
        guard !busy, address.contains("@") else { return }
        let client = store.client
        let model = self.model
        let email = address
        busy = true
        failure = nil
        canType = false
        defer { busy = false }
        do {
            let found = try await client.discoverServers(email: email)
            let route = account?.oauthProvider.map { found.repairRoute(provider: $0) } ?? found.route
            switch route {
            case .form, .gmail: step = .form(found)
            case .code: step = .code
            case .computer: step = .told(computerSentence)
            case .unavailable(let personal):
                step = .told(
                    personal
                        ? String(localized: "Ce serveur ne connecte pas encore les comptes Outlook.com et Hotmail : voyez avec son administrateur.")
                        : String(localized: "\(email) est un compte professionnel Microsoft 365 : l'administrateur de ce serveur doit d'abord activer Microsoft 365."))
            case .notOffered:
                step = .told(String(localized: "Ce serveur n'offre plus cette connexion : voyez avec son administrateur."))
            }
        } catch {
            // The server answered that it knows no servers for this address (400), or could not look (502).
            if account?.oauthProvider == "microsoft", case .rejected("status400", _)? = error as? PlimailError {
                // Nothing found behind the address, but the account is Microsoft's: the server checks that it is a personal one.
                step = .code
            } else if case .rejected(let reason, _)? = error as? PlimailError, ["status400", "status502"].contains(reason) {
                failure = String(localized: "Aucun serveur n'a été trouvé pour cette adresse. Vérifiez-la.")
                canType = account == nil
            } else {
                failure = manageFailure(model, error)
            }
        }
    }

    private var computerSentence: String {
        account == nil
            ? String(localized: "Ce fournisseur se connecte dans un navigateur : ajoutez ce compte avec Plimail sur ordinateur.")
            : String(localized: "Ce fournisseur se connecte dans un navigateur : reconnectez ce compte avec Plimail sur ordinateur.")
    }
}

/// The code to type at Microsoft, then the wait: the rest happens by itself (`CodeSignInController`).
struct CodeSignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    let email: String
    let title: String
    let linked: @MainActor () -> Void
    let done: @MainActor () async -> Void
    @State private var signIn: CodeSignInController

    init(
        service: any CodeSignInService, email: String, accountId: String?, mailboxOnly: Bool, title: String,
        linked: @escaping @MainActor () -> Void, done: @escaping @MainActor () async -> Void
    ) {
        self.email = email
        self.title = title
        self.linked = linked
        self.done = done
        _signIn = State(initialValue: CodeSignInController(service: service, accountId: accountId, reconnect: mailboxOnly))
    }

    /// Nothing is asked behind the browser, another app or the lock.
    private var inFront: Bool { scenePhase == .active && !model.locked }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) { stepView }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
        .onChange(of: inFront, initial: true) { _, front in signIn.setFront(front) }
        .onChange(of: signIn.step) { _, step in moved(to: step) }
        .onAppear {
            signIn.onLinked = linked
            signIn.begin()
        }
        .onDisappear { signIn.leave() }
    }

    @ViewBuilder
    private var stepView: some View {
        switch signIn.step {
        case .preparing: waiting(String(localized: "Préparation du code…"))
        case .code(let code, let offline): codeStep(code, offline: offline)
        case .connecting: waiting(String(localized: "Ouverture de la boîte mail…"))
        case .imapOff: imapStep
        case .failed(let failure):
            sentence(failure.text).accessibilityIdentifier("signInFailure")
            Button { signIn.retry() } label: { WrappingLabel(text: failure.button) }
                .buttonStyle(PrimaryButtonStyle())
                .accessibilityIdentifier("signInAgain")
        case .done:
            Label("Compte connecté", systemImage: "checkmark.circle").plimailFont(17, weight: .medium).foregroundStyle(Color.ink)
                .accessibilityIdentifier("signInDone")
        }
    }

    @ViewBuilder
    private func codeStep(_ code: DeviceSignInCode, offline: Bool) -> some View {
        sentence(String(localized: "Ouvrez la page de Microsoft, saisissez ce code et connectez-vous avec \(email)."))
        CodeBox(code: code) { Clipboard.copy(code.userCode, for: signIn.secondsLeft) }
            .id(code.id)
        Button {
            // Checked again here: only a page of Microsoft is ever opened.
            if let page = code.page { openURL(page) }
        } label: {
            WrappingLabel(text: String(localized: "Ouvrir la page de Microsoft"))
        }
        .buttonStyle(PrimaryButtonStyle())
        .accessibilityIdentifier("openMicrosoft")
        if offline {
            sentence(String(localized: "Le serveur ne répond pas. Ce code reste valable : Plimail réessaie tout seul."))
                .accessibilityIdentifier("signInOffline")
            Button { signIn.retry() } label: { WrappingLabel(text: String(localized: "Réessayer")) }
                .buttonStyle(SecondaryButtonStyle())
                .accessibilityIdentifier("signInRetry")
        } else {
            waiting(String(localized: "En attente de Microsoft… La suite se fait toute seule."))
        }
    }

    @ViewBuilder
    private var imapStep: some View {
        Text("Outlook.com bloque encore l'accès à cette boîte.").plimailFont(17, weight: .semibold).foregroundStyle(Color.ink)
            .accessibilityIdentifier("imapOff")
        sentence(
            String(localized: "Dans les paramètres d'Outlook.com, ouvrez Courrier, puis Transfert et IMAP. Activez « Laisser les appareils et applications utiliser IMAP », enregistrez, puis réessayez ici."))
        Button { signIn.retry() } label: { WrappingLabel(text: String(localized: "Réessayer")) }
            .buttonStyle(PrimaryButtonStyle())
            .accessibilityIdentifier("imapRetry")
        Button {
            if let page = MicrosoftPage.url(MicrosoftPage.outlook) { openURL(page) }
        } label: {
            WrappingLabel(text: String(localized: "Ouvrir Outlook.com"))
        }
        .buttonStyle(SecondaryButtonStyle())
    }

    private func sentence(_ text: String) -> some View {
        Text(text).plimailFont(16).foregroundStyle(Color.ink).fixedSize(horizontal: false, vertical: true)
    }

    private func waiting(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            ProgressView().tint(Color.ink2).accessibilityHidden(true)
            Text(text).plimailFont(15).foregroundStyle(Color.ink2).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("signInWaiting")
    }

    private func moved(to step: CodeSignIn.Step) {
        switch step {
        case .preparing, .connecting: break
        case .code(_, let offline):
            announce(offline ? String(localized: "Le serveur ne répond pas.") : String(localized: "En attente de Microsoft."))
        case .imapOff: announce(String(localized: "Outlook.com bloque encore l'accès à cette boîte."))
        case .failed(let failure):
            // A session that ended goes back to the sign-in screen, as everywhere.
            if failure.reason == .signedOut { _ = model.failure(PlimailError.unauthorized(nil)) } else { announce(failure.text) }
        case .done:
            announce(String(localized: "Compte connecté"))
            Task { await done() }
        }
    }

    private func announce(_ text: String) {
        UIAccessibility.post(notification: .announcement, argument: text)
    }
}

/// The code, large, whole at every text size, and its button « Copier ».
private struct CodeBox: View {
    let code: DeviceSignInCode
    let copy: () -> Void
    @State private var copied = false

    var body: some View {
        VStack(spacing: 16) {
            // The largest that fits on one line; past that (a long code, a narrow screen) it wraps, never cut.
            ViewThatFits(in: .horizontal) {
                Text(code.userCode).plimailFont(36, weight: .semibold, design: .monospaced).fixedSize()
                line(44)
                line(34)
                line(26)
                Text(code.userCode).font(.system(size: 26, weight: .semibold, design: .monospaced))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(Color.ink)
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text("Code à saisir chez Microsoft"))
            .accessibilityValue(Text(code.spoken))
            .accessibilityIdentifier("microsoftCode")
            Button {
                copy()
                copied = true
                UIAccessibility.post(notification: .announcement, argument: String(localized: "Code copié"))
            } label: {
                Label(copied ? String(localized: "Copié") : String(localized: "Copier"), systemImage: copied ? "checkmark" : "doc.on.doc")
            }
            .buttonStyle(SecondaryButtonStyle())
            .accessibilityIdentifier("copyCode")
        }
        .padding(16)
        .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.line, lineWidth: 1))
    }

    /// Fixed sizes: what a very large text setting falls back to when its own size does not fit.
    private func line(_ size: CGFloat) -> some View {
        Text(code.userCode).font(.system(size: size, weight: .semibold, design: .monospaced)).fixedSize()
    }
}

/// The label of a wide button, on as many lines as a large text needs.
private struct WrappingLabel: View {
    let text: String

    var body: some View {
        Text(text).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
    }
}

/// Gmail's two steps, each a link to where it is done.
struct GmailSteps: View {
    var body: some View {
        Text("Gmail demande un mot de passe d'application, pas votre mot de passe habituel.")
            .plimailFont(15).foregroundStyle(Color.ink)
        step(1, String(localized: "Activer la validation en deux étapes"), GmailPassword.twoStepPage)
            .accessibilityIdentifier("gmailStep1")
        step(2, String(localized: "Créer un mot de passe d'application"), GmailPassword.passwordPage)
            .accessibilityIdentifier("gmailStep2")
    }

    @ViewBuilder
    private func step(_ number: Int, _ title: String, _ page: String) -> some View {
        if let url = URL(string: page) {
            Link(destination: url) { Text("\(number). \(title)").plimailFont(15, weight: .medium).foregroundStyle(Color.info) }
        }
    }
}

/// A screen with a code or a password: the picture iOS takes for the app switcher shows the mark instead, PIN or not.
private struct AppSwitcherCover: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content.overlay { if scenePhase != .active { PrivacyCover() } }
    }
}

extension View {
    func hiddenInAppSwitcher() -> some View { modifier(AppSwitcherCover()) }
}
