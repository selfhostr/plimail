import PlimailKit
import SwiftUI

/// docs/design/mobile/Contacts.dc.html: the search over every contact, the filters "Tous", "Contacts" (entered by
/// the user) and "Collectés" (from sent mail), and the list by letter. A contact opens on its addresses and
/// numbers; an address starts a message. Its "…" menu edits it (the creation form, filled in) or deletes it, with
/// "Annuler" in the toast.
struct ContactsView: View {
    enum Filter: Hashable {
        case all, saved, collected

        var collected: Bool? {
            switch self {
            case .all: nil
            case .saved: false
            case .collected: true
            }
        }
    }

    /// Opened from Réglages: a back button leads the header, the tab bar being no longer the way in.
    var pushed = false

    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var query = ""
    @State private var filter = Filter.all
    @State private var contacts: [Contact] = []
    @State private var total: Int?
    @State private var loaded = false
    @State private var failed = false
    /// The search and filter `contacts` answers.
    @State private var shown: Key?
    @State private var creating = false
    @State private var path: [Contact] = []

    var body: some View {
        NavigationStack(path: $path) {
            VStack(alignment: .leading, spacing: 0) {
                header
                list
            }
            .background(Color.canvas.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .navigationTitle("Contacts")
            .navigationDestination(for: Contact.self) { contact in
                ContactDetailView(contact: contact, onSaved: replace, onDelete: remove)
            }
        }
        .tint(Color.ink)
        .task(id: Key(query: query, filter: filter)) { await load() }
        .sheet(isPresented: $creating) {
            ContactFormSheet { contact in
                contacts.append(contact)
                total = total.map { $0 + 1 }
            }
        }
    }

    private func replace(_ contact: Contact) {
        guard let index = contacts.firstIndex(where: { $0.id == contact.id }) else { return }
        contacts[index] = contact
    }

    /// The contact leaves the list now; the server hears of it once the toast has gone, so "Annuler" has nothing
    /// to put back on the server.
    private func remove(_ contact: Contact) {
        path.removeAll()
        let index = contacts.firstIndex(where: { $0.id == contact.id })
        if index != nil {
            contacts.removeAll { $0.id == contact.id }
            total = total.map { max(0, $0 - 1) }
        }
        let store = self.store
        let model = self.model
        let list = $contacts
        let count = $total
        let putBack: @MainActor () -> Void = {
            guard !list.wrappedValue.contains(where: { $0.id == contact.id }) else { return }
            list.wrappedValue.insert(contact, at: min(index ?? 0, list.wrappedValue.count))
            count.wrappedValue = count.wrappedValue.map { $0 + 1 }
        }
        store.show(
            String(localized: "Contact supprimé"),
            undo: putBack,
            commit: {
                guard store.sample == nil else { return }
                do {
                    try await store.client.deleteContact(id: contact.id)
                } catch {
                    putBack()
                    if let text = model.failure(error) { store.show(text, isError: true) }
                }
            })
    }

    private struct Key: Equatable {
        let query: String
        let filter: Filter
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                if pushed {
                    IconButton(symbol: "chevron.left", label: String(localized: "Retour")) { dismiss() }
                }
                ScreenTitle(text: String(localized: "Contacts"))
                Spacer()
                IconButton(symbol: "person.badge.plus", label: String(localized: "Nouveau contact")) { creating = true }
                    .padding(.trailing, -10)
                    .accessibilityIdentifier("newContactButton")
            }
            SearchField(text: $query, prompt: searchPrompt, identifier: "contactSearchField")
            HStack(spacing: 8) {
                FilterChip(title: String(localized: "Tous"), selected: filter == .all, height: 30) { filter = .all }
                FilterChip(title: String(localized: "Contacts"), selected: filter == .saved, height: 30) { filter = .saved }
                    .accessibilityIdentifier("filter-saved")
                FilterChip(title: String(localized: "Collectés"), selected: filter == .collected, height: 30) {
                    filter = .collected
                }
                .accessibilityIdentifier("filter-collected")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    private var searchPrompt: String {
        guard let total, filter == .all, query.isEmpty else { return String(localized: "Rechercher") }
        return String(localized: "Rechercher \(total) contacts")
    }

    private var list: some View {
        List {
            ForEach(Contact.grouped(contacts)) { group in
                Text(group.letter)
                    .plimailFont(13, weight: .semibold)
                    .foregroundStyle(Color.ink2)
                    .padding(.horizontal, 16)
                    .padding(.top, 10)
                    .padding(.bottom, 4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                    .listRowStyle()
                ForEach(group.contacts) { contact in
                    // A tap rather than a link: no disclosure chevron, the row drawn as in the mockup.
                    ContactRow(contact: contact)
                        .onTapGesture { path.append(contact) }
                        .accessibilityAction(named: Text("Ouvrir")) { path.append(contact) }
                        .listRowStyle()
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
        .environment(\.defaultMinListRowHeight, 0)
        .refreshable { await load() }
        .overlay {
            if !loaded {
                ProgressView().tint(Color.ink2)
            } else if contacts.isEmpty {
                if failed {
                    EmptyState(
                        text: String(localized: "Impossible de charger les contacts."), symbol: "exclamationmark.triangle"
                    ) {
                        loaded = false
                        Task { await load() }
                    }
                } else if query.isEmpty {
                    EmptyState(text: String(localized: "Aucun contact."), symbol: "person.2")
                } else {
                    EmptyState(text: String(localized: "Aucun résultat."), symbol: "magnifyingglass")
                }
            }
        }
    }

    private func load() async {
        let store = self.store
        let model = self.model
        if let sample = store.sample {
            contacts = sample.contacts.filter { contact in
                (filter.collected == nil || contact.isCollected == filter.collected)
                    && (query.isEmpty || contact.name.localizedStandardContains(query)
                        || (contact.email ?? "").localizedStandardContains(query))
            }
            total = sample.contacts.count
            loaded = true
            return
        }
        let key = Key(query: query, filter: filter)
        do {
            if !query.isEmpty { try await Task.sleep(for: .milliseconds(250)) }
            let page = try await store.client.contacts(query: query, collected: filter.collected)
            contacts = page.contacts
            shown = key
            if query.isEmpty, filter == .all { total = page.total }
            failed = false
        } catch is CancellationError {
            return
        } catch {
            guard model.failure(error) != nil else { return }
            // Not the previous search's contacts as if they answered this one.
            if shown != key { contacts = [] }
            failed = true
        }
        loaded = true
    }
}

private struct ContactRow: View {
    let contact: Contact

    var body: some View {
        HStack(spacing: 12) {
            InitialAvatar(initial: contact.initial)
            VStack(alignment: .leading, spacing: 2) {
                Text(contact.name).plimailFont(15).foregroundStyle(Color.ink).lineLimit(1)
                if let email = contact.email {
                    Text(email).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.bottom, 10)
            .overlay(alignment: .bottom) { RowDivider() }
            .padding(.top, 10)
        }
        .padding(.horizontal, 16)
        .background(Color.canvas)
        .contentShape(Rectangle())
    }
}

/// One contact: its addresses (each starts a message) and its numbers.
struct ContactDetailView: View {
    @Environment(MailStore.self) private var store
    @Environment(\.openURL) private var openURL
    @State private var contact: Contact
    @State private var editing = false
    @State private var confirmingDelete = false
    private let onSaved: (Contact) -> Void
    private let onDelete: (Contact) -> Void

    init(
        contact: Contact, onSaved: @escaping (Contact) -> Void = { _ in },
        onDelete: @escaping (Contact) -> Void = { _ in }
    ) {
        _contact = State(initialValue: contact)
        self.onSaved = onSaved
        self.onDelete = onDelete
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                VStack(spacing: 8) {
                    InitialAvatar(initial: contact.initial, size: 72)
                    Text(contact.name)
                        .plimailFont(22, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .multilineTextAlignment(.center)
                    if let organization = contact.organization {
                        Text(organization).plimailFont(15).foregroundStyle(Color.ink2)
                    }
                    if contact.isCollected {
                        Text("Collecté depuis vos envois").plimailFont(13).foregroundStyle(Color.ink3)
                    }
                }
                .padding(.top, 12)
                let emails = [contact.email].compactMap { $0 } + contact.otherEmails
                if !emails.isEmpty {
                    Card {
                        ForEach(emails, id: \.self) { email in
                            DetailRow(label: String(localized: "E-mail"), value: email, symbol: "square.and.pencil") {
                                store.write(Draft(to: [email]))
                            }
                            .accessibilityHint("Écrit un message à cette adresse")
                        }
                    }
                }
                if !contact.phones.isEmpty {
                    Card {
                        ForEach(contact.phones, id: \.self) { phone in
                            DetailRow(label: String(localized: "Téléphone"), value: phone, symbol: "phone") {
                                let digits = phone.filter { $0.isNumber || $0 == "+" }
                                if let url = URL(string: "tel:\(digits)") { openURL(url) }
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button("Modifier", systemImage: "pencil") { editing = true }
                        .accessibilityIdentifier("editContactButton")
                    Button("Supprimer", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        .accessibilityIdentifier("deleteContactButton")
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("Actions du contact")
                .accessibilityIdentifier("contactMenu")
            }
        }
        .sheet(isPresented: $editing) {
            ContactFormSheet(editing: contact) { saved in
                contact = saved
                onSaved(saved)
            }
        }
        .confirmationDialog("Supprimer ce contact ?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Supprimer", role: .destructive) { onDelete(contact) }
        }
    }
}

private struct DetailRow: View {
    let label: String
    let value: String
    let symbol: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(label).plimailFont(13).foregroundStyle(Color.ink2)
                    Text(value).plimailFont(16).foregroundStyle(Color.info).lineLimit(3)
                }
                Spacer()
                Image(systemName: symbol).plimailFont(16).foregroundStyle(Color.ink2)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .overlay(alignment: .bottom) { RowDivider() }
    }
}

/// "Nouveau contact", or "Modifier" when `editing` is given: a name, an address, a number, an organisation.
private struct ContactFormSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    private let editing: Contact?
    private let done: (Contact) -> Void
    @State private var name: String
    @State private var email: String
    @State private var phone: String
    @State private var organization: String
    @State private var saving = false
    @State private var failure: String?

    init(editing: Contact? = nil, done: @escaping (Contact) -> Void) {
        self.editing = editing
        self.done = done
        _name = State(initialValue: editing?.name ?? "")
        _email = State(initialValue: editing?.email ?? "")
        _phone = State(initialValue: editing?.phones.first ?? "")
        _organization = State(initialValue: editing?.organization ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Nom", text: $name)
                        .textContentType(.name)
                        .accessibilityIdentifier("contactNameField")
                    TextField("Organisation", text: $organization)
                        .textContentType(.organizationName)
                        .accessibilityIdentifier("contactOrganizationField")
                }
                Section {
                    TextField("Adresse e-mail", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("contactEmailField")
                    TextField("Téléphone", text: $phone)
                        .keyboardType(.phonePad)
                        .textContentType(.telephoneNumber)
                }
                if let failure {
                    Section { ErrorText(message: failure) }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color.canvas)
            .navigationTitle(editing == nil ? "Nouveau contact" : "Modifier le contact")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(editing == nil ? "Ajouter" : "Enregistrer") { Task { await save() } }
                        .disabled(saving || !canSave)
                        .accessibilityIdentifier("saveContactButton")
                }
            }
        }
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
    }

    private var canSave: Bool {
        let email = email.trimmingCharacters(in: .whitespaces)
        let hasName = !name.trimmingCharacters(in: .whitespaces).isEmpty
        return (hasName || !email.isEmpty) && (email.isEmpty || Recipients.isValid(email))
    }

    private func save() async {
        let store = self.store
        let model = self.model
        saving = true
        defer { saving = false }
        let input = NewContact(name: name, email: email, phone: phone, organization: organization)
        do {
            let contact: Contact
            if let editing {
                if store.sample == nil {
                    contact = try await store.client.update(editing, to: input)
                } else {
                    var edited = editing
                    edited.name = name
                    edited.email = email.isEmpty ? nil : email
                    edited.phones = phone.isEmpty ? Array(editing.phones.dropFirst()) : [phone] + editing.phones.dropFirst()
                    edited.organization = organization.isEmpty ? nil : organization
                    contact = edited
                }
            } else if store.sample == nil {
                contact = try await store.client.create(input)
            } else {
                contact = Contact(id: UUID().uuidString, name: name, email: email.isEmpty ? nil : email)
            }
            done(contact)
            store.show(editing == nil ? String(localized: "Contact ajouté") : String(localized: "Contact modifié"))
            dismiss()
        } catch {
            failure = model.failure(error)
        }
    }
}

#Preview("Contacts") {
    ContactsView().previewEnvironment()
}

#Preview("Fiche") {
    NavigationStack {
        ContactDetailView(contact: SampleData.preview.contacts[0])
    }
    .previewEnvironment()
}
