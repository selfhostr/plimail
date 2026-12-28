import PlimailKit
import PlimailPush
import SwiftUI
import UIKit

// The settings pages the API lets a phone manage: signatures, notifications (preview, per account, quiet hours),
// the lock and the PGP keys. the mobile mockup Settings.

/// A grouped page of the settings: the canvas, a title in the bar, rows in cards.
struct SettingsPage<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) { content }
                .padding(16)
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
    }
}

struct Footnote: View {
    let text: String

    var body: some View {
        Text(text).plimailFont(13).foregroundStyle(Color.ink2).padding(.horizontal, 4)
    }
}

// MARK: Signatures

/// The signatures, and which one each account writes with.
struct SignaturesView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var signatures: [MailSignature]?
    @State private var failure: String?

    var body: some View {
        SettingsPage(title: String(localized: "Signatures")) {
            if let signatures {
                Card {
                    ForEach(signatures) { signature in
                        NavigationLink {
                            SignatureEditor(signature: signature) { await load() }
                        } label: {
                            SettingsRow(symbol: "signature", title: signature.name, value: nil)
                        }
                        .buttonStyle(.plain)
                    }
                    NavigationLink {
                        SignatureEditor(signature: nil) { await load() }
                    } label: {
                        SettingsRow(symbol: "plus", title: String(localized: "Nouvelle signature"), value: nil)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("newSignatureRow")
                }
                if !signatures.isEmpty {
                    SectionLabel(text: String(localized: "Signature de chaque compte"), top: 0)
                        .padding(.horizontal, -12)
                    Card {
                        ForEach(store.accounts) { account in
                            HStack(spacing: 12) {
                                AccountChip(account: account, size: 28)
                                Text(account.email).plimailFont(15).foregroundStyle(Color.ink).lineLimit(1)
                                Spacer(minLength: 8)
                                ThemedPicker(
                                    title: String(localized: "Signature"), selection: assigned(account, signatures),
                                    options: [(String?.none, String(localized: "Aucune"))]
                                        + signatures.map { (String?.some($0.id), $0.name) })
                            }
                            .padding(.horizontal, 14)
                            .frame(minHeight: 52)
                            .overlay(alignment: .bottom) { RowDivider() }
                        }
                    }
                }
                if let failure { ErrorText(message: failure) }
            } else {
                ProgressView().tint(Color.ink2).frame(maxWidth: .infinity).padding(40)
            }
        }
        .task { await load() }
    }

    private func assigned(_ account: MailAccount, _ signatures: [MailSignature]) -> Binding<String?> {
        Binding(
            get: { signatures.contains { $0.id == account.signatureId } ? account.signatureId : nil },
            set: { next in Task { await assign(account, next) } })
    }

    private func load() async {
        let store = self.store
        let model = self.model
        if store.sample != nil {
            signatures = []
            return
        }
        do {
            async let list = store.client.signatures()
            try await store.loadAccounts()
            signatures = try await list
        } catch {
            failure = model.failure(error)
            if signatures == nil { signatures = [] }
        }
    }

    private func assign(_ account: MailAccount, _ signatureId: String?) async {
        let store = self.store
        let model = self.model
        do {
            try await store.client.assignSignature(accountId: account.id, signatureId: signatureId)
            try await store.loadAccounts()
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }
}

/// A signature: its name and its text. One with images or a layout the phone cannot write is only renamed.
private struct SignatureEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let signature: MailSignature?
    let saved: () async -> Void
    @State private var name: String
    @State private var text: String
    @State private var saving = false
    @State private var confirmingDelete = false
    @State private var failure: String?

    init(signature: MailSignature?, saved: @escaping () async -> Void) {
        self.signature = signature
        self.saved = saved
        _name = State(initialValue: signature?.name ?? "")
        _text = State(initialValue: signature?.plainText ?? "")
    }

    private var editsText: Bool { signature?.isSimple ?? true }

    var body: some View {
        SettingsPage(title: signature == nil ? String(localized: "Nouvelle signature") : String(localized: "Signature")) {
            Card {
                TextField("Nom", text: $name)
                    .plimailFont(16)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 48)
                    .accessibilityIdentifier("signatureNameField")
            }
            Card {
                if editsText {
                    TextEditor(text: $text)
                        .plimailFont(16)
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 160)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .accessibilityLabel("Texte de la signature")
                        .accessibilityIdentifier("signatureTextField")
                } else {
                    Text(signature?.plainText ?? "")
                        .plimailFont(16)
                        .foregroundStyle(Color.ink2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                }
            }
            if !editsText {
                Footnote(
                    text: String(
                        localized: "Cette signature contient des images ou une mise en forme que le téléphone ne sait pas modifier : seul son nom peut changer ici. Modifiez-la dans la version web de Plimail."))
            }
            if let failure { ErrorText(message: failure) }
            if signature != nil {
                Button(role: .destructive) {
                    confirmingDelete = true
                } label: {
                    Text("Supprimer la signature")
                        .plimailFont(16, weight: .medium)
                        .foregroundStyle(Color.warningInk)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 16))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("deleteSignatureButton")
            }
        }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Enregistrer") { Task { await save() } }
                    .disabled(saving || name.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("saveSignatureButton")
            }
        }
        .themedConfirmation(String(localized: "Supprimer cette signature ?"), isPresented: $confirmingDelete) {
            [MenuAction(title: String(localized: "Supprimer"), role: .destructive, identifier: "confirmDeleteSignature") {
                Task { await delete() }
            }]
        }
    }

    private func save() async {
        let store = self.store
        let model = self.model
        saving = true
        defer { saving = false }
        let name = name.trimmingCharacters(in: .whitespaces)
        do {
            if store.sample == nil {
                if let signature {
                    try await store.client.updateSignature(
                        id: signature.id, name: name, html: editsText ? MailSignature.html(fromPlain: text) : nil)
                } else {
                    _ = try await store.client.createSignature(name: name, html: MailSignature.html(fromPlain: text))
                }
            }
            await saved()
            dismiss()
        } catch {
            failure = model.failure(error)
        }
    }

    private func delete() async {
        let store = self.store
        let model = self.model
        guard let signature else { return }
        do {
            if store.sample == nil { try await store.client.deleteSignature(id: signature.id) }
            await saved()
            try? await store.loadAccounts()
            dismiss()
        } catch {
            failure = model.failure(error)
        }
    }
}

// MARK: Notifications

/// What this phone's pushes show, then the quiet hours of the server's notifications. The push itself is switched
/// on by the system permission.
struct NotificationsView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var hours = QuietHours()
    @State private var loaded = false
    @State private var failure: String?
    @State private var preview = PushCenter.shared.preview
    @State private var reactivating = false
    /// Where each account notifies, the computer and the phone apart (`notifications`; on an older server only on or off,
    /// `notifications_muted`, shared with the web).
    @State private var places: [String: AccountNotification] = [:]
    /// The same as the server last said: what the switches go back to after a refusal.
    @State private var heldPlaces: [String: AccountNotification] = [:]
    @State private var placeWrites = ChoiceQueue()
    @State private var placeRefused = false
    @State private var mutedLoaded = false

    var body: some View {
        SettingsPage(title: String(localized: "Notifications")) {
            Card {
                HStack {
                    Text("Aperçu des notifications").plimailFont(16).foregroundStyle(Color.ink)
                    Spacer()
                    ThemedPicker(
                        title: String(localized: "Aperçu des notifications"), selection: $preview,
                        options: NotificationPreview.allCases.map { ($0, Self.label($0)) },
                        identifier: "notificationPreviewPicker")
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
            }
            .onChange(of: preview) { _, choice in
                Task { await PushCenter.shared.setPreview(choice) }
            }
            Footnote(text: Self.explanation(preview))
            if let problem = PushCenter.shared.problem { pushProblem(problem) }
            if !store.accounts.isEmpty {
                Text("Par compte")
                    .plimailFont(13, weight: .medium)
                    .foregroundStyle(Color.ink2)
                    .padding(.horizontal, 4)
                    .padding(.top, 4)
                    .accessibilityAddTraits(.isHeader)
                Card {
                    ForEach(store.accounts) { account in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 12) {
                                AccountChip(account: account, size: 28)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(account.name).plimailFont(16).foregroundStyle(Color.ink)
                                    Text(account.email).plimailFont(13).foregroundStyle(Color.ink2)
                                }
                                Spacer()
                                if places[account.id]?.knowsPlaces != true {
                                    Toggle(String(localized: "Notifications de \(account.name)"), isOn: notifies(account.id))
                                        .labelsHidden()
                                        .tint(Color.info)
                                        .accessibilityIdentifier("accountNotifications-\(account.id)")
                                }
                            }
                            if let place = places[account.id], place.knowsPlaces {
                                PlaceSwitches(
                                    name: account.name, choice: place.choice, identifier: "accountNotifications-\(account.id)"
                                ) { phone, computer in
                                    Task { await setPlace(account.id, phone: phone, computer: computer) }
                                }
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .overlay(alignment: .bottom) { RowDivider() }
                    }
                }
                .disabled(!mutedLoaded)
                Footnote(text: accountsNote)
            }
            if store.chat.phase == .ready { ChatPlacesSection() }
            Card {
                HStack {
                    Text("Heures calmes").plimailFont(16).foregroundStyle(Color.ink)
                    Spacer()
                    Toggle("Heures calmes", isOn: binding(\.enabled)).labelsHidden().tint(Color.info)
                        .accessibilityIdentifier("quietHoursToggle")
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
                .overlay(alignment: .bottom) { RowDivider() }
                if hours.enabled {
                    timeRow(String(localized: "De"), \.start)
                    timeRow(String(localized: "quietHours.end"), \.end)
                }
            }
            .disabled(!loaded)
            Footnote(text: String(localized: "Pendant les heures calmes, Plimail n'envoie aucune notification."))
            if let failure { ErrorText(message: failure) }
        }
        .task { await load() }
        .task { await loadMuted() }
        // The Messagerie was not opened yet in this session: its conversations are read for their switches.
        .task { if store.chat.phase != .ready { await store.chat.refresh() } }
    }

    /// An older server turns an account on or off everywhere.
    private var accountsNote: String {
        if places.values.contains(where: { $0.knowsPlaces }) {
            return String(
                localized: "Chaque compte notifie sur l'ordinateur, sur l'iPhone ou sur les deux. Sans aucun des deux, il ne notifie plus. Un nouveau compte notifie partout.")
        }
        return String(
            localized: "Un compte coupé ne notifie plus, ni sur l'iPhone ni sur l'ordinateur. Un nouveau compte notifie.")
    }

    static func label(_ preview: NotificationPreview) -> String {
        switch preview {
        case .full: String(localized: "Complet")
        case .sender: String(localized: "Expéditeur seulement")
        case .hidden: String(localized: "Aucun")
        }
    }

    static func explanation(_ preview: NotificationPreview) -> String {
        let shown = switch preview {
        case .full: String(localized: "Les notifications montrent l'expéditeur, l'objet et le début du message.")
        case .sender: String(localized: "Les notifications montrent seulement l'expéditeur.")
        case .hidden: String(localized: "Les notifications disent seulement « Nouveau message ».")
        }
        let system = String(
            localized: "Pour les masquer quand l'iPhone est verrouillé : Réglages de l'iPhone › Notifications › Afficher les aperçus.")
        return "\(shown) \(system)"
    }

    /// This phone gets nothing: why, and the way back.
    private func pushProblem(_ problem: PushMemory.Problem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(problem.text.text)
                .plimailFont(14)
                .foregroundStyle(Color.warningInk)
                .accessibilityIdentifier("pushProblem")
            Button(PushMemory.Problem.reactivate.text) { Task { await reactivate() } }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(reactivating)
                .accessibilityIdentifier("pushReactivate")
        }
        .padding(.horizontal, 4)
    }

    private func reactivate() async {
        reactivating = true
        defer { reactivating = false }
        failure = await PushCenter.shared.register(client: store.client) ? nil : PushMemory.Problem.notReactivated.text
    }

    private func timeRow(_ title: String, _ keyPath: WritableKeyPath<QuietHours, String>) -> some View {
        HStack {
            Text(title).plimailFont(16).foregroundStyle(Color.ink)
            Spacer()
            DatePicker(
                title, selection: time(keyPath), displayedComponents: .hourAndMinute
            )
            .labelsHidden()
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 50)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private func binding(_ keyPath: WritableKeyPath<QuietHours, Bool>) -> Binding<Bool> {
        Binding(
            get: { hours[keyPath: keyPath] },
            set: {
                hours[keyPath: keyPath] = $0
                Task { await save() }
            })
    }

    private func time(_ keyPath: WritableKeyPath<QuietHours, String>) -> Binding<Date> {
        Binding(
            get: { Self.date(hours[keyPath: keyPath]) },
            set: {
                hours[keyPath: keyPath] = Self.clock($0)
                Task { await save() }
            })
    }

    static func date(_ clock: String) -> Date {
        let parts = clock.split(separator: ":").compactMap { Int($0) }
        let calendar = Calendar.current
        return calendar.date(
            bySettingHour: parts.first ?? 0, minute: parts.count > 1 ? parts[1] : 0, second: 0, of: .now) ?? .now
    }

    static func clock(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }

    /// Only a successful read enables the controls: one touch would otherwise save the defaults over the
    /// server's hours.
    private func load() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else {
            loaded = true
            return
        }
        do {
            hours = try await store.client.settings().quietHours
            loaded = true
        } catch {
            failure = model.failure(error)
        }
    }

    /// The switches stay disabled until the server said which accounts are off.
    private func loadMuted() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else {
            places = Dictionary(
                store.accounts.map { ($0.id, AccountNotification(id: $0.id, choice: .all, knowsPlaces: true)) },
                uniquingKeysWith: { _, last in last })
            mutedLoaded = true
            return
        }
        do {
            try await readPlaces()
            mutedLoaded = true
        } catch {
            failure = model.failure(error)
        }
    }

    private func readPlaces() async throws {
        let list = try await store.client.accountNotifications()
        store.chat.learn(from: list)
        heldPlaces = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        // A switch moved meanwhile is newer than this answer; it shows what is held once written.
        if placeWrites.pending == 0 { places = heldPlaces }
    }

    /// The one switch of an older server, on or off.
    private func notifies(_ id: String) -> Binding<Bool> {
        Binding(
            get: { places[id]?.choice != .off },
            set: { on in Task { await setPlace(id, phone: on, computer: nil) } })
    }

    /// Sets one place of an account: shown at once, then written after the taps before it. The other place is read from the
    /// server just before the write, so that what the computer changed meanwhile stays. Once the last write is done the
    /// switches show what the server holds: a refused one goes back.
    private func setPlace(_ id: String, phone: Bool?, computer: Bool?) async {
        let store = self.store
        let model = self.model
        let shown = places[id] ?? AccountNotification(id: id, choice: .all, knowsPlaces: false)
        places[id] = shown.applying(phone: phone, computer: computer)
        guard store.sample == nil else { return }
        if placeWrites.pending == 0 {
            placeRefused = false
            failure = nil
        }
        let refusal = await placeWrites.run {
            heldPlaces[id] = try await store.client.setAccountNotifications(id: id, phone: phone, computer: computer)
        }
        if let refusal {
            placeRefused = true
            failure = model.failure(refusal)
        }
        guard placeWrites.pending == 0 else { return }
        places = heldPlaces
        // What the server holds now, when it can be read; else what it last said, shown already.
        if placeRefused { try? await readPlaces() }
    }

    private func save() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else { return }
        do {
            hours.timezone = TimeZone.current.identifier
            try await store.client.setQuietHours(hours)
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }
}

// MARK: Lock

/// The delay of the automatic lock and the PIN that opens it again.
struct LockSettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var minutes = 0
    @State private var loaded = false
    @State private var newPin = ""
    @State private var currentPin = ""
    @State private var failure: String?
    @State private var done: String?

    private static let delays = [0, 1, 5, 15, 20, 30, 60]

    var body: some View {
        SettingsPage(title: String(localized: "Verrouillage")) {
            Card {
                HStack {
                    Text("Verrouiller après").plimailFont(16).foregroundStyle(Color.ink)
                    Spacer()
                    ThemedPicker(
                        title: String(localized: "Verrouiller après"), selection: delay,
                        options: Self.delays.map { ($0, label($0)) }, identifier: "autoLockPicker")
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
            }
            .disabled(!loaded)
            SectionLabel(text: String(localized: "Code PIN"), top: 0).padding(.horizontal, -12)
            Card {
                pinField(String(localized: "Nouveau code (4 à 8 chiffres)"), $newPin, id: "newPinField")
                pinField(String(localized: "Code actuel, s'il y en a un"), $currentPin, id: "currentPinField")
            }
            Button {
                Task { await setPin() }
            } label: {
                Text("Enregistrer le code").frame(maxWidth: .infinity, minHeight: 50)
                    .plimailFont(16, weight: .semibold)
                    .foregroundStyle(Color.onPrimary)
                    .background(Color.primaryFill, in: RoundedRectangle(cornerRadius: 16))
            }
            .buttonStyle(.plain)
            .disabled(newPin.count < 4)
            .opacity(newPin.count < 4 ? 0.5 : 1)
            .accessibilityIdentifier("savePinButton")
            Button {
                Task { await removePin() }
            } label: {
                Text("Supprimer le code").frame(maxWidth: .infinity, minHeight: 50)
                    .plimailFont(16, weight: .medium)
                    .foregroundStyle(Color.warningInk)
                    .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 16))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("removePinButton")
            if let done { Footnote(text: done) }
            if let failure { ErrorText(message: failure) }
            SectionLabel(text: String(localized: "Widgets"), top: 8).padding(.horizontal, -12)
            Card {
                HStack {
                    Text("Masquer le contenu des widgets").plimailFont(16).foregroundStyle(Color.ink)
                    Spacer()
                    Toggle("Masquer le contenu des widgets", isOn: widgetContentHidden).labelsHidden().tint(Color.info)
                        .accessibilityIdentifier("hideWidgetContentToggle")
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
            }
            Footnote(
                text: String(
                    localized: "Les widgets d'agenda n'affichent alors aucun événement, seulement « Contenu masqué ». Pour que l'écran verrouillé n'affiche aucun widget tant que l'iPhone est verrouillé : Réglages de l'iPhone › Face ID et code › Widgets de l'écran verrouillé."))
        }
        .task { await load() }
    }

    private var widgetContentHidden: Binding<Bool> {
        Binding(get: { model.widgetsHideContent }, set: { model.setWidgetsHideContent($0) })
    }

    private var delay: Binding<Int> {
        Binding(
            get: { Self.delays.contains(minutes) ? minutes : 0 },
            set: { next in
                minutes = next
                Task { await saveDelay() }
            })
    }

    private func label(_ minutes: Int) -> String {
        minutes == 0 ? String(localized: "Jamais") : String(localized: "\(minutes) min")
    }

    private func pinField(_ prompt: String, _ text: Binding<String>, id: String) -> some View {
        SecureField(prompt, text: text)
            .keyboardType(.numberPad)
            .textContentType(.oneTimeCode)
            .plimailFont(16)
            .padding(.horizontal, 14)
            .frame(minHeight: 50)
            .overlay(alignment: .bottom) { RowDivider() }
            .onChange(of: text.wrappedValue) { _, value in
                let digits = String(value.filter(\.isNumber).prefix(8))
                if digits != value { text.wrappedValue = digits }
            }
            .accessibilityIdentifier(id)
    }

    /// Only a successful read enables the delay: no delay chosen shows the default the lock applies, not "Jamais".
    private func load() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else {
            loaded = true
            return
        }
        do {
            minutes = try await store.client.settings().autoLockMinutes ?? LockSettings.defaultMinutes
            loaded = true
        } catch {
            failure = model.failure(error)
        }
    }

    private func saveDelay() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else { return }
        do {
            try await store.client.setAutoLock(minutes: minutes)
            // A delay the server did not keep shows again the one it did.
            minutes = try await store.client.settings().autoLockMinutes ?? LockSettings.defaultMinutes
            // The lock reads its cached settings: refresh them now, not at the next launch.
            await model.loadLock()
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }

    private func setPin() async {
        let store = self.store
        let model = self.model
        do {
            if store.sample == nil {
                try await store.client.setLockPin(newPin, currentPin: currentPin.nilIfEmpty)
                // The server took it: the phone's own check follows at once, the old PIN no longer opens it offline.
                model.pinAccepted(newPin)
                await model.loadLock()
            }
            newPin = ""
            currentPin = ""
            failure = nil
            done = String(localized: "Code enregistré.")
        } catch {
            done = nil
            failure = model.failure(error)
        }
    }

    private func removePin() async {
        let store = self.store
        let model = self.model
        do {
            if store.sample == nil {
                try await store.client.removeLockPin(currentPin: currentPin.nilIfEmpty)
                model.pinRemoved()
                await model.loadLock()
            }
            currentPin = ""
            failure = nil
            done = String(localized: "Code supprimé.")
        } catch {
            done = nil
            failure = model.failure(error)
        }
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

// MARK: PGP

/// The OpenPGP keys: the user's own (made or imported in Plimail on a computer; their private part reaches the
/// phone encrypted and opens only here, with its passphrase) and the keyring of correspondents' public keys, with
/// their fingerprints, an import of a public key, the "verified" mark and removal.
struct PGPKeysView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var own: [PGPOwnKey]?
    @State private var ring: [PGPRingKey]?
    @State private var failure: String?
    @State private var importing = false

    var body: some View {
        SettingsPage(title: String(localized: "Clés PGP")) {
            SectionLabel(text: String(localized: "Vos clés"), top: 0)
            if let own {
                if own.isEmpty {
                    Footnote(text: String(localized: "Vous n'avez pas encore de clé. Créez-en une dans Plimail sur ordinateur : elle servira aussi ici."))
                } else {
                    Card { ForEach(own) { key in ownRow(key) } }
                    Footnote(text: String(localized: "La clé privée arrive chiffrée par sa phrase de passe et ne s'ouvre que sur ce téléphone, en mémoire, jusqu'au verrouillage de l'app."))
                }
            }
            SectionLabel(text: String(localized: "Trousseau"), top: 8)
            if let ring {
                Card {
                    ForEach(ring) { key in ringRow(key) }
                    Button { importing = true } label: {
                        SettingsRow(symbol: "plus", title: String(localized: "Importer une clé publique"), value: nil)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("pgpImportRow")
                }
                Footnote(text: String(localized: "Comparez l'empreinte avec celle que votre correspondant vous donne de vive voix, puis marquez la clé comme vérifiée."))
            }
            if own == nil || ring == nil, failure == nil {
                ProgressView().tint(Color.ink2).frame(maxWidth: .infinity, minHeight: 80)
            }
            if let failure { ErrorText(message: failure) }
        }
        .task { await load() }
        .sheet(isPresented: $importing) {
            PGPImportSheet { await load() }
        }
    }

    private func ownRow(_ key: PGPOwnKey) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(key.emails.joined(separator: ", ")).plimailFont(16).foregroundStyle(Color.ink)
            FingerprintText(fingerprint: key.fingerprint)
            Text(key.protection == .login
                ? String(localized: "Protégée par le mot de passe du compte")
                : String(localized: "Protégée par sa phrase de passe"))
                .plimailFont(12)
                .foregroundStyle(Color.ink2)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { RowDivider() }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pgpOwnKey")
    }

    private func ringRow(_ key: PGPRingKey) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(key.email).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1).truncationMode(.middle)
                    if key.verified {
                        Image(systemName: "checkmark.seal.fill").plimailFont(13).foregroundStyle(Color.info)
                            .accessibilityLabel("Vérifiée")
                    }
                }
                FingerprintText(fingerprint: key.fingerprint)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            ThemedMenu(sections: {
                [
                    MenuSection([
                        MenuAction(
                            title: key.verified ? String(localized: "Marquer comme non vérifiée") : String(localized: "Marquer comme vérifiée"),
                            symbol: key.verified ? "xmark.seal" : "checkmark.seal"
                        ) { Task { await setVerified(key, !key.verified) } }
                    ]),
                    MenuSection([
                        MenuAction(title: String(localized: "Retirer du trousseau"), symbol: "trash", role: .destructive) {
                            Task { await remove(key) }
                        }
                    ]),
                ]
            }) {
                Image(systemName: "ellipsis").plimailFont(16).foregroundStyle(Color.ink2)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Actions pour \(key.email)")
            .accessibilityIdentifier("pgpRingMenu-\(key.email)")
        }
        .padding(.leading, 14)
        .padding(.vertical, 6)
        .overlay(alignment: .bottom) { RowDivider() }
        .accessibilityIdentifier("pgpRingKey-\(key.email)")
    }

    private func load() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else {
            own = []
            ring = []
            return
        }
        do {
            async let keys = store.client.pgpOwnKeys()
            async let keyring = store.client.pgpKeyring()
            let (loadedOwn, loadedRing) = try await (keys, keyring)
            own = loadedOwn
            ring = loadedRing
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }

    private func setVerified(_ key: PGPRingKey, _ verified: Bool) async {
        do {
            try await store.client.setPgpKeyVerified(fingerprint: key.fingerprint, verified)
            await load()
        } catch {
            failure = model.failure(error)
        }
    }

    private func remove(_ key: PGPRingKey) async {
        do {
            try await store.client.removeFromPgpKeyring(fingerprint: key.fingerprint)
            await load()
        } catch {
            failure = model.failure(error)
        }
    }
}

/// A fingerprint in groups of four, monospaced and selectable, to compare with its owner's.
struct FingerprintText: View {
    let fingerprint: String

    var body: some View {
        Text(formatFingerprint(fingerprint))
            .font(.system(size: 12, design: .monospaced))
            .foregroundStyle(Color.ink2)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel("Empreinte \(formatFingerprint(fingerprint))")
    }
}

/// Pasting a correspondent's public key: read on the phone first (what it is, its fingerprint), then sent to the
/// keyring. A private key is refused here and never sent.
private struct PGPImportSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let done: () async -> Void
    @State private var text = ""
    @State private var keys: [PGPKeyInfo] = []
    @State private var problem: String?
    @State private var saving = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Collez la clé publique (« -----BEGIN PGP PUBLIC KEY BLOCK----- »).")
                        .plimailFont(14)
                        .foregroundStyle(Color.ink2)
                    TextEditor(text: $text)
                        .font(.system(size: 12, design: .monospaced))
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .scrollContentBackground(.hidden)
                        .padding(8)
                        .frame(minHeight: 160)
                        .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 12))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.line, lineWidth: 1))
                        .accessibilityIdentifier("pgpImportField")
                    Button {
                        if let pasted = UIPasteboard.general.string { text = pasted }
                    } label: {
                        Label("Coller", systemImage: "doc.on.clipboard").plimailFont(14, weight: .medium)
                    }
                    .foregroundStyle(Color.info)
                    ForEach(keys, id: \.fingerprint) { key in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(key.emails.joined(separator: ", ")).plimailFont(15, weight: .medium)
                                .foregroundStyle(Color.ink)
                            FingerprintText(fingerprint: key.fingerprint)
                            if key.expired || key.revoked || !key.canEncrypt {
                                Text(key.revoked ? String(localized: "Clé révoquée") : key.expired
                                    ? String(localized: "Clé expirée") : String(localized: "Cette clé ne peut pas chiffrer"))
                                    .plimailFont(12)
                                    .foregroundStyle(Color.warningInk)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityIdentifier("pgpImportPreview")
                    }
                    ErrorText(message: problem)
                    Button(action: save) {
                        if saving { ProgressView().tint(Color.onPrimary) } else { Text("Importer") }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(keys.isEmpty || saving)
                    .accessibilityIdentifier("pgpImportSubmit")
                }
                .padding(16)
            }
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle("Importer une clé")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }.foregroundStyle(Color.info)
                }
            }
        }
        .presentationBackground(Color.canvas)
        // Read again at each change, off the main thread; a newer text cancels the reading of the one before.
        .task(id: text) { await inspect(text) }
    }

    private func inspect(_ value: String) async {
        keys = []
        problem = nil
        guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        let found = try? await PGPEngine.inspect(value)
        guard !Task.isCancelled, value == text else { return }
        guard let found else {
            problem = String(localized: "Ce texte n'est pas une clé OpenPGP.")
            return
        }
        if found.contains(where: \.isPrivate) {
            problem = String(localized: "C'est une clé privée : seule la clé publique de votre correspondant s'importe ici.")
            return
        }
        keys = found
    }

    private func save() {
        guard !keys.isEmpty, !saving else { return }
        let armored = text
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.client.addToPgpKeyring(armored: armored)
                await done()
                dismiss()
            } catch PlimailError.rejected(_, let message) {
                problem = message ?? String(localized: "Le serveur a refusé cette clé.")
            } catch {
                problem = model.failure(error)
            }
        }
    }
}
