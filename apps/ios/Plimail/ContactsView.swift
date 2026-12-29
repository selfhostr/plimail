import PlimailKit
import SwiftUI

/// the mobile mockup Contacts, pushed from the icon at the right of Courrier's search capsule: the title and the search button, the list by letter with the index on
/// the right, "Nouveau contact". The search (its own line, with the filters "Tous", "Contacts" (entered by the
/// user) and "Collectés" (from sent mail)) opens from the button. A contact opens on its addresses and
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
    @State private var opened: Contact?
    @State private var page = ShellPage(hasBar: false)
    @Environment(\.dismiss) private var dismiss
    @State private var searching = false
    @FocusState private var searchFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            list
        }
        .background(Color.canvas.ignoresSafeArea())
        .overlay(alignment: .bottomTrailing) {
            FloatingButton(label: String(localized: "Nouveau contact")) { creating = true }
            .accessibilityIdentifier("newContactButton")
        }
        // Its own page: reading this list down does not fold the bar of the tab under it.
        .environment(page)
        .toolbar(.hidden, for: .navigationBar)
        .navigationTitle("Contacts")
        .navigationDestination(item: $opened) { contact in
            ContactDetailView(contact: contact, onSaved: replace, onUnsure: { Task { await load() } }, onDelete: remove)
        }
        .tint(Color.ink)
        // Left to the field, the keyboard opens by itself when the list comes back from under the contact.
        .onChange(of: opened) { _, contact in if contact != nil { searchFocused = false } }
        .task(id: Key(query: query, filter: filter)) {
            // Back from a contact the list is not read again: a contact deleted there is still on the server until
            // its toast has gone, and would reappear. A pull reads it.
            if loaded, shown == Key(query: query, filter: filter) { return }
            await load()
        }
        .sheet(isPresented: $creating) {
            ContactFormSheet(
                unsure: { Task { await load() } },
                done: { contact in
                    contacts.append(contact)
                    total = total.map { $0 + 1 }
                    model.refreshPhoneContacts(force: true)
                })
        }
    }

    private func replace(_ contact: Contact) {
        guard let index = contacts.firstIndex(where: { $0.id == contact.id }) else { return }
        contacts[index] = contact
        model.refreshPhoneContacts(force: true)
    }

    /// The contact leaves the list now; the server hears of it once the toast has gone, so "Annuler" has nothing
    /// to put back on the server.
    private func remove(_ contact: Contact) {
        // After the confirmation has closed: a pop in the same pass as its dismissal can be lost.
        Task { @MainActor in opened = nil }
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
                    model.refreshPhoneContacts(force: true)
                } catch {
                    putBack()
                    // It also ends a session the server no longer knows.
                    _ = model.failure(error)
                    let late = LateFailure(error)
                    store.show(late.deleteText(contact.name, in: .contacts), isError: true, stays: true)
                    // It may be gone: the list says it.
                    if late == .unsure { await load() }
                }
            })
    }

    private struct Key: Equatable {
        let query: String
        let filter: Filter
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !searching {
                HStack(spacing: 0) {
                    Button { dismiss() } label: {
                        Image(systemName: "chevron.left").plimailFont(20, weight: .medium)
                            .foregroundStyle(Color.ink)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Retour")
                    .accessibilityIdentifier("contactsBack")
                    ScreenTitle(text: String(localized: "Contacts"), identifier: "contactsTitle", size: 24)
                }
                .padding(.leading, 8)
                .padding(.top, 4)
            }
            SearchCapsule(
                prompt: searching ? searchPrompt : String(localized: "Rechercher dans les contacts"), hasMenu: false,
                tapIdentifier: "contactSearchButton",
                fieldIdentifier: "contactSearchField", text: $query, active: searching, focus: $searchFocused,
                onMenu: {}, onOpen: { searching = true; searchFocused = true },
                onBack: {
                    searchFocused = false
                    searching = false
                    query = ""
                    filter = .all
                })
            if searching {
                HStack(spacing: 8) {
                    FilterChip(title: String(localized: "Tous"), selected: filter == .all) { filter = .all }
                    FilterChip(title: String(localized: "Contacts"), selected: filter == .saved) { filter = .saved }
                        .accessibilityIdentifier("filter-saved")
                    FilterChip(title: String(localized: "Collectés"), selected: filter == .collected) {
                        filter = .collected
                    }
                    .accessibilityIdentifier("filter-collected")
                }
                .padding(.horizontal, 16)
            }
        }
        .padding(.bottom, 4)
    }

    private var searchPrompt: String {
        guard let total, filter == .all, query.isEmpty else { return String(localized: "Rechercher") }
        return String(localized: "Rechercher \(total) contacts")
    }

    private var list: some View {
        let groups = Contact.grouped(contacts)
        return ScrollViewReader { proxy in
            List {
                ForEach(groups) { group in
                    Text(group.letter)
                        .plimailFont(13, weight: .medium)
                        .foregroundStyle(Color.ink2)
                        .padding(.horizontal, 16)
                        .padding(.top, group.id == groups.first?.id ? 0 : 12)
                        .padding(.bottom, 4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityAddTraits(.isHeader)
                        .id(group.letter)
                        .listRowStyle()
                    ForEach(Array(group.contacts.enumerated()), id: \.element.id) { index, contact in
                        // A tap rather than a link: no disclosure chevron, the row drawn as in the mockup.
                        ContactRow(contact: contact, alternate: index.isMultiple(of: 2), last: index == group.contacts.count - 1)
                            .onTapGesture { opened = contact }
                            .accessibilityAction(named: Text("Ouvrir")) { opened = contact }
                            .listRowStyle()
                    }
                }
                // Room for the bar and "Nouveau contact" over the last row.
                Color.clear.frame(height: 140).listRowStyle()
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.immediately)
            .environment(\.defaultMinListRowHeight, 0)
            .reportsScroll()
            .refreshable { await Task { await load() }.value }
            .overlay(alignment: .topTrailing) {
                if groups.count > 1 { AlphabetIndex(letters: groups.map(\.letter)) { proxy.scrollTo($0, anchor: .top) } }
            }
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
    var alternate = true
    var last = false

    var body: some View {
        HStack(spacing: 12) {
            InitialAvatar(initial: contact.initial, background: alternate ? Color.selected : Color.lineStrong)
            VStack(alignment: .leading, spacing: 0) {
                Text(contact.name).plimailFont(15).foregroundStyle(Color.ink).lineLimit(1)
                if let email = contact.email {
                    Text(email).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
            .overlay(alignment: .bottom) { if !last { RowDivider() } }
        }
        .padding(.leading, 16)
        .padding(.trailing, 32)
        .background(Color.canvas)
        .contentShape(Rectangle())
    }
}

/// The letters down the right edge, spread over the height of the list (above the bottom bar): a touch or a drag
/// on one jumps the list to it (or to the next one that has contacts), with a tick each time the letter changes.
private struct AlphabetIndex: View {
    let letters: [String]
    let jump: (String) -> Void
    private static let all = (65...90).compactMap { Unicode.Scalar($0).map { String(Character($0)) } }
    /// Free space kept above the letters and below them (the bottom bar and its button sit there).
    private static let top: CGFloat = 8
    private static let bottom: CGFloat = 110
    @State private var last: String?

    var body: some View {
        GeometryReader { geo in
            let step = max(14, min(24, (geo.size.height - Self.top - Self.bottom) / CGFloat(Self.all.count)))
            VStack(spacing: 0) {
                ForEach(Self.all, id: \.self) { letter in
                    Text(letter)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(letter == last ? Color.ink : Color.ink2)
                        .frame(width: 22, height: step)
                }
            }
            .padding(.trailing, 2)
            .padding(.top, Self.top)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0, coordinateSpace: .local).onChanged { value in
                    let index = min(max(Int((value.location.y - Self.top) / step), 0), Self.all.count - 1)
                    guard let target = Self.all[index...].first(where: letters.contains) ?? letters.last,
                        target != last
                    else { return }
                    last = target
                    jump(target)
                }
                .onEnded { _ in last = nil }
            )
            .sensoryFeedback(.selection, trigger: last) { _, new in new != nil }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .accessibilityHidden(true)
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
    private let onUnsure: () -> Void
    private let onDelete: (Contact) -> Void

    init(
        contact: Contact, onSaved: @escaping (Contact) -> Void = { _ in }, onUnsure: @escaping () -> Void = {},
        onDelete: @escaping (Contact) -> Void = { _ in }
    ) {
        _contact = State(initialValue: contact)
        self.onSaved = onSaved
        self.onUnsure = onUnsure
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
                ThemedMenu(actions: {
                    [
                        MenuAction(title: String(localized: "Modifier"), symbol: "pencil", identifier: "editContactButton") {
                            editing = true
                        },
                        MenuAction(
                            title: String(localized: "Supprimer"), symbol: "trash", role: .destructive,
                            identifier: "deleteContactButton"
                        ) { confirmingDelete = true },
                    ]
                }) {
                    Image(systemName: "ellipsis")
                        .plimailFont(17, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Actions du contact")
                .accessibilityIdentifier("contactMenu")
            }
        }
        .sheet(isPresented: $editing) {
            ContactFormSheet(
                editing: contact, unsure: onUnsure,
                done: { saved in
                    contact = saved
                    onSaved(saved)
                })
        }
        .themedConfirmation(String(localized: "Supprimer ce contact ?"), isPresented: $confirmingDelete) {
            [
                MenuAction(title: String(localized: "Supprimer"), role: .destructive, identifier: "confirmDeleteContact") {
                    onDelete(contact)
                }
            ]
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
    /// The form is closed, and the contact may have been saved: the list is to be read again.
    private let unsure: () -> Void
    private let done: (Contact) -> Void
    @State private var name: String
    @State private var email: String
    @State private var phone: String
    @State private var organization: String
    @State private var opening = OpenForm<NewContact, Contact>()
    @State private var saving = false
    @State private var failure: String?

    init(editing: Contact? = nil, unsure: @escaping () -> Void, done: @escaping (Contact) -> Void) {
        self.editing = editing
        self.unsure = unsure
        self.done = done
        _name = State(initialValue: editing?.name ?? "")
        _email = State(initialValue: editing?.email ?? "")
        _phone = State(initialValue: editing?.phones.first ?? "")
        _organization = State(initialValue: editing?.organization ?? "")
    }

    var body: some View {
        VStack(spacing: 0) {
            EditorHeader(
                title: editing == nil ? String(localized: "Nouveau contact") : String(localized: "Modifier le contact"),
                close: close, closeIdentifier: "cancelContactButton",
                confirmLabel: editing == nil ? String(localized: "Ajouter") : String(localized: "Enregistrer"),
                confirmIdentifier: "saveContactButton", canConfirm: canSave, busy: saving,
                confirm: { Task { await save() } })
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    EditorRow(label: String(localized: "Nom"), labelWidth: 100) {
                        EditorTextField(prompt: String(localized: "Nom"), text: $name)
                            .textContentType(.name)
                            .accessibilityIdentifier("contactNameField")
                    }
                    EditorRow(label: String(localized: "Organisation"), labelWidth: 100) {
                        EditorTextField(prompt: String(localized: "Organisation"), text: $organization)
                            .textContentType(.organizationName)
                            .accessibilityIdentifier("contactOrganizationField")
                    }
                    EditorRow(label: String(localized: "E-mail"), labelWidth: 100) {
                        EditorTextField(prompt: String(localized: "Adresse e-mail"), text: $email)
                            .keyboardType(.emailAddress)
                            .textContentType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("contactEmailField")
                    }
                    EditorRow(label: String(localized: "Téléphone"), labelWidth: 100) {
                        EditorTextField(prompt: String(localized: "Téléphone"), text: $phone)
                            .keyboardType(.phonePad)
                            .textContentType(.telephoneNumber)
                            .accessibilityIdentifier("contactPhoneField")
                    }
                    if let failure {
                        ErrorText(message: failure).padding(.vertical, 12)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Color.canvas.ignoresSafeArea())
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
        .onAppear { opening.isOpen = true }
        .onDisappear { opening.isOpen = false }
    }

    private var canSave: Bool {
        let email = email.trimmingCharacters(in: .whitespaces)
        let hasName = !name.trimmingCharacters(in: .whitespaces).isEmpty
        return (hasName || !email.isEmpty) && (email.isEmpty || Recipients.isValid(email))
    }

    /// Closed from here on: a save that fails while the sheet goes down is said outside of it.
    private func close() {
        opening.isOpen = false
        dismiss()
    }

    private func save() async {
        let store = self.store
        let model = self.model
        let opening = self.opening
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
                let creation = opening.creation { store.client.contactCreation() }
                contact = try await creation.save(input)
            } else {
                contact = Contact(id: UUID().uuidString, name: name, email: email.isEmpty ? nil : email)
            }
            done(contact)
            store.show(editing == nil ? String(localized: "Contact ajouté") : String(localized: "Contact modifié"))
            // Closed meanwhile, it would close the form opened since.
            if opening.isOpen { dismiss() }
        } catch let error where !opening.isOpen {
            // It also ends a session the server no longer knows.
            _ = model.failure((error as? CreateRemoved)?.cause ?? error)
            guard let late = opening.late(error) else { return }
            let typed: String = input.name.trimmingCharacters(in: .whitespaces)
            store.show(late.saveText(typed.isEmpty ? input.email : typed, in: .contacts), isError: true, stays: true)
            if late != .failed { unsure() }
        } catch let problem as CreateProblem {
            failure = problem.text(forContact: true)
        } catch let removed as CreateRemoved {
            failure = removed.text(forContact: true)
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
