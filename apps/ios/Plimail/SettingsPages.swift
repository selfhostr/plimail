import PlimailKit
import SwiftUI

// The settings pages the API lets a phone manage: signatures, notifications (the quiet hours), the lock and the
// PGP keys. docs/design/mobile/Settings.dc.html.

/// A grouped page of the settings: the canvas, a title in the bar, rows in cards.
private struct SettingsPage<Content: View>: View {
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

private struct Footnote: View {
    let text: String

    var body: some View {
        Text(text).font(.system(size: 13)).foregroundStyle(Color.ink2).padding(.horizontal, 4)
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
                                Text(account.email).font(.system(size: 15)).foregroundStyle(Color.ink).lineLimit(1)
                                Spacer(minLength: 8)
                                Picker("Signature", selection: assigned(account, signatures)) {
                                    Text("Aucune").tag(String?.none)
                                    ForEach(signatures) { Text($0.name).tag(String?.some($0.id)) }
                                }
                                .labelsHidden()
                                .tint(Color.ink2)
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
                    .font(.system(size: 16))
                    .padding(.horizontal, 14)
                    .frame(minHeight: 48)
                    .accessibilityIdentifier("signatureNameField")
            }
            Card {
                if editsText {
                    TextEditor(text: $text)
                        .font(.system(size: 16))
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 160)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .accessibilityLabel("Texte de la signature")
                        .accessibilityIdentifier("signatureTextField")
                } else {
                    Text(signature?.plainText ?? "")
                        .font(.system(size: 16))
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
                        .font(.system(size: 16, weight: .medium))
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
        .confirmationDialog("Supprimer cette signature ?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Supprimer", role: .destructive) { Task { await delete() } }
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
    @State private var previews = PushCenter.shared.previews

    var body: some View {
        SettingsPage(title: String(localized: "Notifications")) {
            Card {
                HStack {
                    Text("Afficher l'expéditeur et l'objet").font(.system(size: 16)).foregroundStyle(Color.ink)
                    Spacer()
                    Toggle("Afficher l'expéditeur et l'objet", isOn: $previews).labelsHidden().tint(Color.info)
                        .accessibilityIdentifier("pushPreviewsToggle")
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
            }
            .onChange(of: previews) { _, on in
                Task { await PushCenter.shared.setPreviews(on) }
            }
            Footnote(text: String(localized: "Sinon, les notifications de ce téléphone disent seulement « Nouveau message »."))
            Card {
                HStack {
                    Text("Heures calmes").font(.system(size: 16)).foregroundStyle(Color.ink)
                    Spacer()
                    Toggle("Heures calmes", isOn: binding(\.enabled)).labelsHidden().tint(Color.info)
                        .accessibilityIdentifier("quietHoursToggle")
                }
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
                .overlay(alignment: .bottom) { RowDivider() }
                if hours.enabled {
                    timeRow(String(localized: "De"), \.start)
                    timeRow(String(localized: "À"), \.end)
                }
            }
            .disabled(!loaded)
            Footnote(text: String(localized: "Pendant les heures calmes, Plimail n'envoie aucune notification."))
            if let failure { ErrorText(message: failure) }
        }
        .task { await load() }
    }

    private func timeRow(_ title: String, _ keyPath: WritableKeyPath<QuietHours, String>) -> some View {
        HStack {
            Text(title).font(.system(size: 16)).foregroundStyle(Color.ink)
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

    private func load() async {
        let store = self.store
        let model = self.model
        defer { loaded = true }
        guard store.sample == nil else { return }
        do {
            hours = try await store.client.settings().quietHours
        } catch {
            failure = model.failure(error)
        }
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

    private static let delays = [0, 1, 5, 15, 30, 60]

    var body: some View {
        SettingsPage(title: String(localized: "Verrouillage")) {
            Card {
                HStack {
                    Text("Verrouiller après").font(.system(size: 16)).foregroundStyle(Color.ink)
                    Spacer()
                    Picker("Verrouiller après", selection: delay) {
                        ForEach(Self.delays, id: \.self) { Text(label($0)).tag($0) }
                    }
                    .labelsHidden()
                    .tint(Color.ink2)
                    .accessibilityIdentifier("autoLockPicker")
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
                    .font(.system(size: 16, weight: .semibold))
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
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Color.warningInk)
                    .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 16))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("removePinButton")
            if let done { Footnote(text: done) }
            if let failure { ErrorText(message: failure) }
        }
        .task { await load() }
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
            .font(.system(size: 16))
            .padding(.horizontal, 14)
            .frame(minHeight: 50)
            .overlay(alignment: .bottom) { RowDivider() }
            .onChange(of: text.wrappedValue) { _, value in
                let digits = String(value.filter(\.isNumber).prefix(8))
                if digits != value { text.wrappedValue = digits }
            }
            .accessibilityIdentifier(id)
    }

    private func load() async {
        let store = self.store
        let model = self.model
        defer { loaded = true }
        guard store.sample == nil else { return }
        do {
            minutes = try await store.client.settings().autoLockMinutes ?? 0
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

/// The PGP keys. Plimail keeps them in the browser or the app and never on the server, and the API has no route
/// to list, import or remove one yet (reported to the backend lot): this page says what the phone does today.
struct PGPKeysView: View {
    var body: some View {
        SettingsPage(title: String(localized: "Clés PGP")) {
            Card {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Messages chiffrés", systemImage: "lock.shield")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(Color.ink)
                    Text("Les messages chiffrés ou signés sont signalés dans la lecture. Le serveur ne garde jamais vos clés privées : la gestion des clés sur le téléphone arrive avec les routes de clés du serveur.")
                        .font(.system(size: 14))
                        .foregroundStyle(Color.ink2)
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}
