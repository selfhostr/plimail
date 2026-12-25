import PlimailKit
import SwiftUI

// The settings the web alone had: mail accounts (add, edit, remove), sorting rules, labels and the out-of-office
// reply. The same routes as apps/web/src/settings. How a new account signs in is in AccountSignInViews.swift.

/// The server's own sentence when it gave one (a refused address, a failed login), else the app's.
@MainActor
func manageFailure(_ model: AppModel, _ error: any Error) -> String? {
    if let known = error as? PlimailError, case .rejected(let reason, let message) = known {
        switch reason {
        case "status423": return String(localized: "L'écran est verrouillé. Déverrouillez-le, puis réessayez.")
        case "status429": return String(localized: "Trop de tentatives. Réessayez dans une minute.")
        default: if let message { return message }
        }
    }
    return model.failure(error)
}

/// A form page on the canvas.
struct FormPage<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        Form { content }
            .scrollContentBackground(.hidden)
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Color.canvas, for: .navigationBar)
    }
}

private struct Loading: View {
    var body: some View { ProgressView().tint(Color.ink2).frame(maxWidth: .infinity).padding(40) }
}

// MARK: Accounts

/// An account's servers: found from the address (`AccountSignInFlow`), tried before saving, removed after a confirmation.
struct AccountFormView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let account: AccountDetails?
    /// A new account: what the server found for its address (nil: nothing, the servers are typed).
    let found: DiscoveredServers?
    let changeAddress: () -> Void
    let saved: () async -> Void
    @State private var form: AccountForm
    @State private var imapPortText: String
    @State private var smtpPortText: String
    @State private var busy = false
    @State private var confirmingDelete = false
    @State private var failure: String?
    @State private var result: String?
    /// The accounts there were before an « Ajouter » the server never answered: it may have added the account all the same.
    @State private var unanswered: Set<String>?

    init(
        account: AccountDetails?, found: DiscoveredServers? = nil, email: String = "", changeAddress: @escaping () -> Void = {},
        saved: @escaping () async -> Void
    ) {
        self.account = account
        self.found = found
        self.changeAddress = changeAddress
        self.saved = saved
        var initial = account?.form ?? found?.form(email: email) ?? AccountForm()
        if account == nil, found == nil {
            initial.email = email
            initial.name = email
        }
        _form = State(initialValue: initial)
        _imapPortText = State(initialValue: String(initial.imapPort))
        _smtpPortText = State(initialValue: String(initial.smtpPort))
    }

    private var isNew: Bool { account == nil }

    /// What the server knows of the account's sync (`sync_status`); nil for a new account or an older server.
    private var syncStatus: AccountSyncStatus? {
        guard let id = account?.id else { return nil }
        return store.accounts.first { $0.id == id }?.syncStatus
    }

    /// The last good sync and, while it lasts, the last failure in the app's words (never the server's text).
    private func syncSection(_ status: AccountSyncStatus) -> some View {
        Section("Synchronisation") {
            LabeledContent(
                "Dernière réussie",
                value: status.lastSuccessAt.map { $0.formatted(.relative(presentation: .named)) }
                    ?? String(localized: "Jamais"))
            if let reason = status.lastErrorReason {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Circle().fill(Color.warning).frame(width: 8, height: 8).accessibilityHidden(true)
                        Text(
                            status.lastErrorAt.map {
                                String(localized: "Échec \($0.formatted(.relative(presentation: .named)))")
                            } ?? String(localized: "Échec de la dernière synchronisation")
                        )
                        .plimailFont(15, weight: .medium)
                        .foregroundStyle(Color.ink)
                    }
                    Text(reason.text).plimailFont(13).foregroundStyle(Color.ink2)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("accountSyncError")
            }
        }
    }
    private var isOAuth: Bool { account?.oauthProvider != nil }
    /// Gmail with a password: an app password, with the steps to it. Its servers are known, a new account does not ask for them.
    private var isGmail: Bool {
        isNew ? found?.route == .gmail : !isOAuth && GmailPassword.isGmail(imapHost: account?.imapHost ?? "")
    }

    /// An older server that does not say how an address signs in.
    private var oauthNote: String? {
        guard isNew, let found, found.signIn == nil, found.oauth != nil else { return nil }
        return String(localized: "Ce fournisseur demande une connexion OAuth, que le téléphone ne gère pas : ajoutez ce compte avec Plimail sur ordinateur.")
    }

    private var valid: Bool {
        let hasEmail = form.email.contains("@")
        let hasImap = !form.imapHost.trimmingCharacters(in: .whitespaces).isEmpty && Int(imapPortText) != nil
        let smtpOK = form.smtpHost.trimmingCharacters(in: .whitespaces).isEmpty || Int(smtpPortText) != nil
        return hasEmail && hasImap && smtpOK && (!isNew || !form.password.isEmpty)
    }

    var body: some View {
        FormPage(title: isNew ? String(localized: "Nouveau compte") : String(localized: "Modifier le compte")) {
            Section {
                LabeledContent("Adresse", value: form.email)
                if isNew {
                    Button("Changer d'adresse") { changeAddress() }
                        .disabled(busy)
                        .accessibilityIdentifier("changeAddress")
                }
                TextField("Nom du compte", text: $form.name)
                TextField("Nom d'expéditeur", text: $form.senderName)
            }
            if let status = syncStatus { syncSection(status) }
            if isGmail { gmailSection }
            if isOAuth {
                providerSection
            } else if !(isNew && isGmail) {
                serverSections
            }
            if !isOAuth {
                Section {
                    Button("Tester la connexion") { Task { await test() } }.disabled(busy || !valid)
                    if let result { Text(result).plimailFont(14).foregroundStyle(Color.ink2) }
                }
            }
            if let oauthNote {
                Section { Text(oauthNote).plimailFont(14).foregroundStyle(Color.warningInk) }
            }
            if let failure { Section { ErrorText(message: failure) } }
            Section {
                Button(isNew ? String(localized: "Ajouter le compte") : String(localized: "Enregistrer")) { Task { await save() } }
                    .disabled(busy || !valid)
                    .accessibilityIdentifier("saveAccount")
            }
            if !isNew {
                Section {
                    Button("Supprimer le compte", role: .destructive) { confirmingDelete = true }
                        .disabled(busy)
                        .accessibilityIdentifier("deleteAccount")
                }
            }
        }
        .tint(Color.ink)
        .hiddenInAppSwitcher()
        .themedConfirmation(
            String(localized: "Supprimer ce compte de Plimail ?"), isPresented: $confirmingDelete,
            message: String(localized: "Ses messages enregistrés ici seront effacés ; ceux du serveur restent.")
        ) {
            [MenuAction(title: String(localized: "Supprimer le compte"), role: .destructive, identifier: "confirmDeleteAccount") {
                Task { await remove() }
            }]
        }
    }

    private var gmailSection: some View {
        Section("Gmail") {
            GmailSteps()
            SecureField(
                isNew ? String(localized: "Mot de passe d'application") : String(localized: "Mot de passe d'application (inchangé si vide)"), text: $form.password
            )
            .accessibilityIdentifier("appPassword")
        }
    }

    private var providerSection: some View {
        Section {
            Text("Ce compte est connecté par Google ou Microsoft : ses serveurs se modifient avec Plimail sur ordinateur.")
                .plimailFont(13).foregroundStyle(Color.ink2)
            NavigationLink("Se reconnecter") {
                AccountSignInFlow(account: account, mailboxOnly: syncStatus?.lastErrorReason == .imapDisabled, saved: saved)
            }
            .accessibilityIdentifier("reconnectAccount")
        }
    }

    @ViewBuilder
    private var serverSections: some View {
        Section("Réception (IMAP)") {
            TextField("Serveur", text: $form.imapHost)
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            TextField("Port", text: $imapPortText).keyboardType(.numberPad)
            TextField("Identifiant (par défaut l'adresse)", text: $form.user)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            if !isGmail {
                SecureField(isNew ? String(localized: "Mot de passe") : String(localized: "Mot de passe (inchangé si vide)"), text: $form.password)
                    .accessibilityIdentifier("accountPassword")
            }
            Toggle("Ne pas vérifier le certificat", isOn: $form.skipTLSVerify)
        }
        Section("Envoi (SMTP)") {
            TextField("Serveur", text: $form.smtpHost)
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            TextField("Port", text: $smtpPortText).keyboardType(.numberPad)
            HStack {
                Text("Sécurité")
                Spacer(minLength: 8)
                ThemedPicker(
                    title: String(localized: "Sécurité"), selection: $form.smtpSecurity,
                    options: [("SSL", "SSL/TLS"), ("STARTTLS", "STARTTLS")],
                    identifier: "smtpSecurityPicker")
            }
            TextField("Identifiant SMTP (si différent)", text: $form.smtpUser)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            SecureField("Mot de passe SMTP (si différent)", text: $form.smtpPassword)
        }
    }

    private func current() -> AccountForm {
        var out = form
        out.password = GmailPassword.typed(form.password, imapHost: form.imapHost)
        out.imapPort = Int(imapPortText) ?? out.imapPort
        out.smtpPort = Int(smtpPortText) ?? out.smtpPort
        return out
    }

    private func test() async {
        guard !busy else { return }
        let client = store.client
        let model = self.model
        let values = current()
        let id = account?.id
        busy = true
        result = nil
        defer { busy = false }
        do {
            let outcome = try await client.testAccount(values, accountId: id)
            if outcome.imapOK && outcome.smtpOK != false {
                result = String(localized: "La connexion fonctionne.")
            } else {
                result = outcome.message ?? String(localized: "La connexion a échoué. Vérifiez les serveurs et le mot de passe.")
            }
            failure = nil
        } catch {
            failure = manageFailure(model, error)
        }
    }

    private func save() async {
        // Two taps can come before the button is drawn disabled, and the server takes the same address twice.
        guard !busy else { return }
        let client = store.client
        let store = self.store
        let model = self.model
        let values = current()
        let id = account?.id
        busy = true
        failure = nil
        do {
            if let id {
                try await client.updateAccount(id: id, values)
            } else if let before = unanswered,
                try await client.accountDetails().contains(where: {
                    !before.contains($0.id) && AccountAddress.same($0.email, values.email)
                })
            {
                // Added by the request whose answer was lost.
            } else {
                let before: Set<String>
                if let unanswered { before = unanswered } else { before = Set(try await client.accountDetails().map(\.id)) }
                do {
                    try await client.addAccount(values)
                } catch {
                    if PlimailClient.networkError(error) != nil { unanswered = before }
                    throw error
                }
            }
            try? await store.loadAccounts()
            await saved()
            // Still busy while the screen goes away: a last tap adds nothing.
            dismiss()
        } catch {
            failure = manageFailure(model, error)
            busy = false
        }
    }

    private func remove() async {
        guard let id = account?.id else { return }
        let client = store.client
        let store = self.store
        let model = self.model
        busy = true
        defer { busy = false }
        do {
            try await client.deleteAccount(id: id)
            try? await store.loadAccounts()
            await saved()
            dismiss()
        } catch {
            failure = manageFailure(model, error)
        }
    }
}

// MARK: Rules

/// What the rule form edits; a row with anything else in it is only listed, switched and deleted.
private struct RuleDraft {
    struct Condition: Identifiable {
        var id = UUID()
        var field = "from"
        var op = "contains"
        var value = ""
        var headerName = ""
    }
    struct Action: Identifiable {
        var id = UUID()
        var type = "archive"
        var value = ""
    }
    var name = ""
    var accountId: String?
    var all = true
    var conditions = [Condition()]
    var actions = [Action()]
    var stop = false
    var enabled = true

    static let fields = ["from", "to", "subject", "body", "header", "has_attachment", "read_status"]
    static let operators = ["contains", "not_contains", "equals", "starts_with", "ends_with", "regex"]
    static let types = ["move", "archive", "delete", "forward", "mark_read", "star", "set_category", "notify"]
    static let categories = ["primary", "newsletter", "promotion", "automated", "social"]

    /// Nil when the row holds something the form would lose.
    init?(_ rule: SortRule) {
        name = rule.name
        accountId = rule.accountId
        all = rule.conditionLogic != "OR"
        stop = rule.stopProcessing
        enabled = rule.enabled
        conditions = []
        for value in rule.conditions {
            guard let field = value["field"]?.stringValue, Self.fields.contains(field) else { return nil }
            let op = value["operator"]?.stringValue ?? "contains"
            guard Self.operators.contains(op) else { return nil }
            conditions.append(
                Condition(
                    field: field, op: op, value: value["value"]?.stringValue ?? "",
                    headerName: value["headerName"]?.stringValue ?? ""))
        }
        actions = []
        for value in rule.actions {
            guard let type = value["type"]?.stringValue, Self.types.contains(type) else { return nil }
            actions.append(Action(type: type, value: value["value"]?.stringValue ?? ""))
        }
    }

    init() {}

    var problem: String? {
        if name.trimmingCharacters(in: .whitespaces).isEmpty { return String(localized: "Donnez un nom à la règle.") }
        for c in conditions where c.field != "has_attachment" && c.field != "read_status" {
            if c.value.trimmingCharacters(in: .whitespaces).isEmpty { return String(localized: "Une condition n'a pas de valeur.") }
            if c.field == "header" && c.headerName.trimmingCharacters(in: .whitespaces).isEmpty {
                return String(localized: "Indiquez le nom de l'en-tête.")
            }
        }
        for a in actions {
            if a.type == "move" && a.value.trimmingCharacters(in: .whitespaces).isEmpty {
                return String(localized: "Indiquez le dossier de destination.")
            }
            if a.type == "forward" && !a.value.contains("@") { return String(localized: "Indiquez une adresse de transfert.") }
            if a.type == "set_category" && a.value.isEmpty { return String(localized: "Choisissez une catégorie.") }
        }
        return nil
    }

    func rule(id: String) -> SortRule {
        let conds: [JSONValue] = conditions.map { c in
            if c.field == "has_attachment" { return .object(["field": .string(c.field)]) }
            if c.field == "read_status" { return .object(["field": .string(c.field), "value": .string(c.value)]) }
            var o: [String: JSONValue] = [
                "field": .string(c.field), "operator": .string(c.op), "value": .string(c.value),
            ]
            if c.field == "header" { o["headerName"] = .string(c.headerName.trimmingCharacters(in: .whitespaces)) }
            return .object(o)
        }
        let acts: [JSONValue] = actions.map { a in
            if ["move", "forward", "set_category"].contains(a.type) {
                return .object(["type": .string(a.type), "value": .string(a.value.trimmingCharacters(in: .whitespaces))])
            }
            return .object(["type": .string(a.type)])
        }
        return SortRule(
            id: id, accountId: accountId, name: name.trimmingCharacters(in: .whitespaces), enabled: enabled,
            stopProcessing: stop, conditionLogic: all ? "AND" : "OR", conditions: conds, actions: acts)
    }
}

private func fieldTitle(_ f: String) -> String {
    switch f {
    case "from": String(localized: "Expéditeur")
    case "to": String(localized: "Destinataire")
    case "subject": String(localized: "Objet")
    case "body": String(localized: "Contenu")
    case "header": String(localized: "En-tête")
    case "has_attachment": String(localized: "A une pièce jointe")
    default: String(localized: "État de lecture")
    }
}

private func operatorTitle(_ o: String) -> String {
    switch o {
    case "contains": String(localized: "contient")
    case "not_contains": String(localized: "ne contient pas")
    case "equals": String(localized: "est égal à")
    case "starts_with": String(localized: "commence par")
    case "ends_with": String(localized: "finit par")
    default: String(localized: "expression régulière")
    }
}

private func actionTitle(_ t: String) -> String {
    switch t {
    case "move": String(localized: "Déplacer vers un dossier")
    case "archive": String(localized: "Archiver")
    case "delete": String(localized: "Mettre à la corbeille")
    case "forward": String(localized: "Transférer à")
    case "mark_read": String(localized: "Marquer comme lu")
    case "star": String(localized: "Mettre une étoile")
    case "set_category": String(localized: "Classer dans la catégorie")
    default: String(localized: "Notifier")
    }
}

private func categoryTitle(_ c: String) -> String {
    switch c {
    case "primary": String(localized: "Principale")
    case "newsletter": String(localized: "Lettres d'information")
    case "promotion": String(localized: "Promotions")
    case "automated": String(localized: "Automatiques")
    default: String(localized: "Réseaux sociaux")
    }
}

/// The sorting rules, in the order the server applies them.
struct RulesView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var rules: [SortRule]?
    @State private var failure: String?

    var body: some View {
        FormPage(title: String(localized: "Règles de tri")) {
            if let rules {
                Section {
                    ForEach(rules) { rule in
                        HStack {
                            if let draft = RuleDraft(rule) {
                                NavigationLink {
                                    RuleEditor(rule: rule, draft: draft) { await load() }
                                } label: {
                                    ruleLabel(rule)
                                }
                            } else {
                                ruleLabel(rule)
                            }
                            Toggle("", isOn: enabledBinding(rule)).labelsHidden().fixedSize()
                        }
                        .swipeActions {
                            Button("Supprimer", role: .destructive) { Task { await remove(rule) } }
                        }
                    }
                    NavigationLink {
                        RuleEditor(rule: nil, draft: RuleDraft()) { await load() }
                    } label: {
                        Label("Nouvelle règle", systemImage: "plus")
                    }
                    .accessibilityIdentifier("newRuleRow")
                } footer: {
                    Text("Les règles s'appliquent aux nouveaux messages. Glissez une règle vers la gauche pour la supprimer.")
                }
            } else {
                Loading()
            }
            if let failure { Section { ErrorText(message: failure) } }
        }
        .tint(Color.ink)
        .task { await load() }
    }

    private func ruleLabel(_ rule: SortRule) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(rule.name).plimailFont(16).foregroundStyle(Color.ink)
            Text(accountName(rule.accountId)).plimailFont(13).foregroundStyle(Color.ink2)
        }
    }

    private func accountName(_ id: String?) -> String {
        guard let id, let account = store.accounts.first(where: { $0.id == id }) else {
            return String(localized: "Tous les comptes")
        }
        return account.email
    }

    private func enabledBinding(_ rule: SortRule) -> Binding<Bool> {
        Binding(
            get: { rule.enabled },
            set: { value in
                var next = rule
                next.enabled = value
                Task { await save(next) }
            })
    }

    private func load() async {
        let client = store.client
        let model = self.model
        if store.sample != nil {
            rules = []
            return
        }
        do {
            rules = try await client.sortRules()
            failure = nil
        } catch {
            failure = manageFailure(model, error)
            if rules == nil { rules = [] }
        }
    }

    private func save(_ rule: SortRule) async {
        let client = store.client
        let model = self.model
        do {
            try await client.saveSortRule(rule)
            failure = nil
        } catch {
            failure = manageFailure(model, error)
        }
        await load()
    }

    private func remove(_ rule: SortRule) async {
        let client = store.client
        let model = self.model
        do {
            try await client.deleteSortRule(id: rule.id)
            failure = nil
        } catch {
            failure = manageFailure(model, error)
        }
        await load()
    }
}

private struct RuleEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let rule: SortRule?
    let saved: () async -> Void
    @State private var draft: RuleDraft
    @State private var busy = false
    @State private var confirmingDelete = false
    @State private var failure: String?

    init(rule: SortRule?, draft: RuleDraft, saved: @escaping () async -> Void) {
        self.rule = rule
        self.saved = saved
        _draft = State(initialValue: draft)
    }

    var body: some View {
        FormPage(title: rule == nil ? String(localized: "Nouvelle règle") : String(localized: "Modifier la règle")) {
            Section {
                TextField("Nom", text: $draft.name)
                Picker("Compte", selection: $draft.accountId) {
                    Text("Tous les comptes").tag(String?.none)
                    ForEach(store.accounts) { Text($0.email).tag(String?.some($0.id)) }
                }
                Toggle("Activée", isOn: $draft.enabled)
            }
            Section("Si") {
                Picker("Les messages qui remplissent", selection: $draft.all) {
                    Text("toutes les conditions").tag(true)
                    Text("au moins une condition").tag(false)
                }
                ForEach($draft.conditions) { $condition in
                    VStack(alignment: .leading, spacing: 8) {
                        Picker("Champ", selection: $condition.field) {
                            ForEach(RuleDraft.fields, id: \.self) { Text(fieldTitle($0)).tag($0) }
                        }
                        if condition.field == "header" {
                            TextField("Nom de l'en-tête", text: $condition.headerName)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                        if condition.field == "read_status" {
                            Picker("État", selection: $condition.value) {
                                Text("Lu").tag("read")
                                Text("Non lu").tag("unread")
                            }
                            .onAppear { if condition.value.isEmpty { condition.value = "read" } }
                        } else if condition.field != "has_attachment" {
                            Picker("Opérateur", selection: $condition.op) {
                                ForEach(RuleDraft.operators, id: \.self) { Text(operatorTitle($0)).tag($0) }
                            }
                            TextField("Valeur", text: $condition.value)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                    }
                }
                .onDelete { draft.conditions.remove(atOffsets: $0) }
                Button("Ajouter une condition") { draft.conditions.append(.init()) }
            }
            Section("Alors") {
                ForEach($draft.actions) { $action in
                    VStack(alignment: .leading, spacing: 8) {
                        Picker("Action", selection: $action.type) {
                            ForEach(RuleDraft.types, id: \.self) { Text(actionTitle($0)).tag($0) }
                        }
                        if action.type == "move" {
                            TextField("Dossier (chemin exact)", text: $action.value)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                        if action.type == "forward" {
                            TextField("Adresse", text: $action.value)
                                .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                        if action.type == "set_category" {
                            Picker("Catégorie", selection: $action.value) {
                                Text("Choisir").tag("")
                                ForEach(RuleDraft.categories, id: \.self) { Text(categoryTitle($0)).tag($0) }
                            }
                        }
                    }
                }
                .onDelete { draft.actions.remove(atOffsets: $0) }
                Button("Ajouter une action") { draft.actions.append(.init()) }
                Toggle("Ne plus appliquer d'autres règles ensuite", isOn: $draft.stop)
            }
            if let failure { Section { ErrorText(message: failure) } }
            Section {
                Button("Enregistrer") { Task { await save() } }.disabled(busy)
                    .accessibilityIdentifier("saveRule")
            }
            if rule != nil {
                Section {
                    Button("Supprimer la règle", role: .destructive) { confirmingDelete = true }.disabled(busy)
                }
            }
        }
        .tint(Color.ink)
        .themedConfirmation(String(localized: "Supprimer cette règle ?"), isPresented: $confirmingDelete) {
            [MenuAction(title: String(localized: "Supprimer la règle"), role: .destructive, identifier: "confirmDeleteRule") {
                Task { await remove() }
            }]
        }
    }

    private func save() async {
        if let problem = draft.problem {
            failure = problem
            return
        }
        let client = store.client
        let model = self.model
        let next = draft.rule(id: rule?.id ?? "")
        busy = true
        defer { busy = false }
        do {
            try await client.saveSortRule(next)
            await saved()
            dismiss()
        } catch {
            failure = manageFailure(model, error)
        }
    }

    private func remove() async {
        guard let id = rule?.id else { return }
        let client = store.client
        let model = self.model
        busy = true
        defer { busy = false }
        do {
            try await client.deleteSortRule(id: id)
            await saved()
            dismiss()
        } catch {
            failure = manageFailure(model, error)
        }
    }
}

// MARK: Labels

private let labelColors = [
    "#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899",
]

/// The labels: create, rename, recolour, delete.
struct LabelsView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var labels: [MailLabel]?
    @State private var failure: String?
    @State private var editing: LabelDraft?
    @State private var removing: MailLabel?

    var body: some View {
        FormPage(title: String(localized: "Étiquettes")) {
            if let labels {
                Section {
                    ForEach(labels) { label in
                        Button {
                            editing = LabelDraft(id: label.id, name: label.name, color: label.color)
                        } label: {
                            HStack(spacing: 12) {
                                Circle().fill(Color(accountHex: label.color) ?? Color.ink3).frame(width: 14, height: 14)
                                Text(label.name).plimailFont(16).foregroundStyle(Color.ink)
                                Spacer()
                            }
                        }
                        .swipeActions {
                            Button("Supprimer", role: .destructive) { removing = label }
                        }
                    }
                    Button {
                        editing = LabelDraft(id: nil, name: "", color: labelColors[5])
                    } label: {
                        Label("Nouvelle étiquette", systemImage: "plus")
                    }
                    .accessibilityIdentifier("newLabelRow")
                } footer: {
                    Text("Touchez une étiquette pour la modifier, glissez-la vers la gauche pour la supprimer.")
                }
            } else {
                Loading()
            }
            if let failure { Section { ErrorText(message: failure) } }
        }
        .tint(Color.ink)
        .task { await load() }
        .sheet(item: $editing) { draft in
            LabelSheet(draft: draft) { saved in
                await save(saved)
            }
        }
        .themedConfirmation(
            String(localized: "Supprimer cette étiquette ?"),
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            message: String(localized: "Elle est retirée de tous les messages.")
        ) {
            let label = removing
            return [MenuAction(title: String(localized: "Supprimer l'étiquette"), role: .destructive, identifier: "confirmDeleteLabel") {
                if let label { Task { await remove(label) } }
            }]
        }
    }

    private func load() async {
        let client = store.client
        let model = self.model
        if store.sample != nil {
            labels = []
            return
        }
        do {
            labels = try await client.labels()
            failure = nil
        } catch {
            failure = manageFailure(model, error)
            if labels == nil { labels = [] }
        }
    }

    private func save(_ draft: LabelDraft) async {
        let client = store.client
        let model = self.model
        let name = draft.name.trimmingCharacters(in: .whitespaces)
        do {
            if let id = draft.labelId {
                try await client.updateLabel(id: id, name: name, color: draft.color)
            } else {
                try await client.createLabel(name: name, color: draft.color)
            }
            failure = nil
        } catch {
            failure = manageFailure(model, error)
        }
        await load()
    }

    private func remove(_ label: MailLabel) async {
        let client = store.client
        let model = self.model
        do {
            try await client.deleteLabel(id: label.id)
            failure = nil
        } catch {
            failure = manageFailure(model, error)
        }
        await load()
    }
}

private struct LabelDraft: Identifiable {
    /// Nil for a label not yet created.
    var labelId: String?
    var name: String
    var color: String
    /// A new label has no id yet, so the sheet needs its own identity.
    let id = UUID()

    init(id: String?, name: String, color: String) {
        labelId = id
        self.name = name
        self.color = color
    }
}

private struct LabelSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State var draft: LabelDraft
    let onSave: (LabelDraft) async -> Void

    init(draft: LabelDraft, onSave: @escaping (LabelDraft) async -> Void) {
        _draft = State(initialValue: draft)
        self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            FormPage(title: draft.labelId == nil ? String(localized: "Nouvelle étiquette") : String(localized: "Étiquette")) {
                Section {
                    TextField("Nom", text: $draft.name).accessibilityIdentifier("labelName")
                }
                Section("Couleur") {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4), spacing: 14) {
                        ForEach(labelColors, id: \.self) { hex in
                            Button {
                                draft.color = hex
                            } label: {
                                Circle().fill(Color(accountHex: hex) ?? Color.ink3).frame(width: 34, height: 34)
                                    .overlay {
                                        if draft.color == hex {
                                            Image(systemName: "checkmark").foregroundStyle(Color.white)
                                                .plimailFont(14, weight: .bold)
                                        }
                                    }
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(hex)
                        }
                    }
                    .padding(.vertical, 6)
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annuler") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Enregistrer") {
                        Task {
                            await onSave(draft)
                            dismiss()
                        }
                    }
                    .disabled(draft.name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .tint(Color.ink)
    }
}

// MARK: Out of office

/// The out-of-office reply of one account, with the dates it runs between.
struct AutoReplyView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var accountId: String?
    @State private var reply: AutoReply?
    @State private var useDates = false
    @State private var start = Date()
    @State private var end = Date().addingTimeInterval(7 * 86400)
    @State private var busy = false
    @State private var saved = false
    @State private var failure: String?

    private static let day: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    var body: some View {
        FormPage(title: String(localized: "Répondeur d'absence")) {
            Section {
                Picker("Compte", selection: $accountId) {
                    ForEach(store.accounts) { Text($0.email).tag(String?.some($0.id)) }
                }
            }
            if reply != nil {
                Section {
                    Toggle("Répondre automatiquement", isOn: binding(\.enabled))
                    Toggle("Entre deux dates", isOn: $useDates)
                    if useDates {
                        DatePicker("Du", selection: $start, displayedComponents: .date)
                        DatePicker("Au", selection: $end, in: start..., displayedComponents: .date)
                    }
                    Stepper(
                        "Une réponse par expéditeur tous les \(reply?.intervalDays ?? 4) jours",
                        value: Binding(get: { reply?.intervalDays ?? 4 }, set: { reply?.intervalDays = $0 }),
                        in: 1...30)
                } footer: {
                    if let reason = reply?.engineReason { Text(reason) }
                }
                Section("Message") {
                    Picker("Objet", selection: binding(\.subjectMode)) {
                        Text("Personnalisé").tag("custom")
                        Text("Re : objet du message").tag("reply")
                    }
                    if reply?.subjectMode == "custom" {
                        TextField("Objet", text: binding(\.subject))
                    }
                    TextField("Votre message", text: binding(\.bodyText), axis: .vertical)
                        .lineLimit(5...12)
                }
                if let failure { Section { ErrorText(message: failure) } }
                Section {
                    Button(saved ? String(localized: "Enregistré") : String(localized: "Enregistrer")) {
                        Task { await save() }
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("saveAutoReply")
                }
            } else if let failure {
                Section { ErrorText(message: failure) }
            } else {
                Loading()
            }
        }
        .tint(Color.ink)
        .task {
            if accountId == nil { accountId = store.accounts.first?.id }
            await load()
        }
        .onChange(of: accountId) { _, _ in Task { await load() } }
    }

    private func binding<T>(_ path: WritableKeyPath<AutoReply, T>) -> Binding<T> {
        Binding(
            get: { (reply ?? AutoReply())[keyPath: path] },
            set: {
                reply?[keyPath: path] = $0
                saved = false
            })
    }

    private func load() async {
        guard let accountId else { return }
        let client = store.client
        let model = self.model
        if store.sample != nil {
            reply = AutoReply()
            return
        }
        reply = nil
        do {
            let loaded = try await client.autoReply(accountId: accountId)
            useDates = loaded.startDate != nil || loaded.endDate != nil
            if let s = loaded.startDate, let d = Self.day.date(from: s) { start = d }
            if let e = loaded.endDate, let d = Self.day.date(from: e) { end = d }
            reply = loaded
            failure = nil
        } catch {
            failure = manageFailure(model, error)
        }
    }

    private func save() async {
        guard let accountId, var next = reply else { return }
        let client = store.client
        let model = self.model
        next.startDate = useDates ? Self.day.string(from: start) : nil
        next.endDate = useDates ? Self.day.string(from: end) : nil
        busy = true
        defer { busy = false }
        do {
            try await client.saveAutoReply(accountId: accountId, next)
            saved = true
            failure = nil
        } catch {
            failure = manageFailure(model, error)
        }
    }
}
