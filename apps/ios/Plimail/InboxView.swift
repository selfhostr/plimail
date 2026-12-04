import PlimailKit
import SwiftUI

/// What the mail list shows: every account's inbox, one account's inbox, or one mailbox.
enum MailScope: Hashable {
    case all
    case account(String)
    case mailbox(Mailbox)

    /// Where a delete is permanent: the Trash and the Drafts.
    var deletesPermanently: Bool {
        if case .mailbox(let mailbox) = self { return mailbox.role == .trash || mailbox.role == .drafts }
        return false
    }
}

/// How a message leaves the list.
enum Removal {
    case archive
    case trash
}

/// docs/design/mobile/Inbox.dc.html: the account chips, the search over the loaded list, the messages split
/// into "Aujourd'hui" and "Plus anciens", "Écrire". Swipe right: read or unread; left: archive, and all the way:
/// trash, both with "Annuler" in the toast. Pull down: sync.
struct InboxView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var scope = MailScope.all
    @State private var messages: [MessageSummary] = []
    @State private var query = ""
    @State private var loaded = false
    @State private var failed = false
    @State private var showingMailboxes = false
    @State private var path: [MessageSummary] = []

    var body: some View {
        NavigationStack(path: $path) {
            VStack(alignment: .leading, spacing: 0) {
                header
                list
            }
            .background(Color.canvas.ignoresSafeArea())
            .overlay(alignment: .bottomTrailing) {
                FloatingButton(symbol: "square.and.pencil", title: String(localized: "Écrire"), label: String(localized: "Écrire")) {
                    store.write()
                }
                .accessibilityIdentifier("composeButton")
            }
            .navigationTitle("Courrier")
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: MessageSummary.self) { message in
                ReadView(
                    summary: message, neighbours: filtered, scope: scope,
                    onRead: { id, read in setRead(id, read) },
                    onStar: { id, starred in update(id) { $0.isStarred = starred } },
                    onRemove: { message, removal in remove(message, removal) },
                    onMoved: { id in messages.removeAll { $0.id == id } })
            }
        }
        .tint(Color.info)
        .task(id: scope) { await load() }
        .sheet(isPresented: $showingMailboxes) {
            MailboxesSheet(scope: $scope)
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                IconButton(symbol: "line.3.horizontal", label: String(localized: "Boîtes et dossiers")) {
                    showingMailboxes = true
                }
                .padding(.leading, -10)
                .accessibilityIdentifier("mailboxesButton")
                Spacer()
                IconButton(
                    symbol: "arrow.triangle.2.circlepath", label: String(localized: "Synchroniser"), size: 18,
                    color: .ink2
                ) {
                    Task { await sync() }
                }
                .padding(.trailing, -10)
                .accessibilityIdentifier("syncButton")
            }
            ScreenTitle(text: title, identifier: "listTitle")
            chips
            SearchField(text: $query, prompt: String(localized: "Rechercher"))
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                FilterChip(title: String(localized: "Toutes"), selected: scope == .all) { scope = .all }
                    .accessibilityIdentifier("chip-all")
                ForEach(store.accounts) { account in
                    Button { scope = .account(account.id) } label: {
                        AccountChip(account: account, size: 32)
                            .padding(3)
                            .overlay {
                                if scope == .account(account.id) { Circle().stroke(Color.ink, lineWidth: 2) }
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(account.name)
                    .accessibilityAddTraits(scope == .account(account.id) ? .isSelected : [])
                    .accessibilityIdentifier("chip-\(account.initials)")
                }
            }
        }
        .padding(.horizontal, -16)
        .contentMargins(.horizontal, 16, for: .scrollContent)
    }

    private var list: some View {
        let shown = filtered
        let today = shown.filter { $0.date.map(Calendar.current.isDateInToday) ?? false }
        let older = shown.filter { !($0.date.map(Calendar.current.isDateInToday) ?? false) }
        return List {
            if !today.isEmpty {
                SectionLabel(text: String(localized: "Aujourd'hui"), top: 10).listRowStyle()
                ForEach(Array(today.enumerated()), id: \.element.id) { index, message in
                    row(message, index: index, showsPreview: true)
                }
            }
            if !older.isEmpty {
                SectionLabel(text: String(localized: "Plus anciens"), top: 14).listRowStyle()
                ForEach(Array(older.enumerated()), id: \.element.id) { index, message in
                    row(message, index: index, showsPreview: false)
                }
            }
            // Room for "Écrire" over the last row.
            Color.clear.frame(height: 72).listRowStyle()
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 0)
        .refreshable { await sync() }
        .overlay { placeholder }
    }

    private func row(_ message: MessageSummary, index: Int, showsPreview: Bool) -> some View {
        MessageRow(message: message, index: index, showsPreview: showsPreview)
            .contentShape(Rectangle())
            .onTapGesture { path.append(message) }
            .accessibilityAction(named: Text("Ouvrir")) { path.append(message) }
            .listRowStyle()
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                Button {
                    setRead(message.id, !message.isRead, sendToServer: true)
                } label: {
                    Label(message.isRead ? "Non lu" : "Lu", systemImage: message.isRead ? "envelope.badge" : "envelope.open")
                }
                .tint(Color.info)
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                // The first button is the one a full swipe runs.
                Button(role: .destructive) { remove(message, .trash) } label: {
                    Label("Corbeille", systemImage: "trash")
                }
                .tint(Color.warning)
                Button { remove(message, .archive) } label: {
                    Label("Archiver", systemImage: "archivebox")
                }
                .tint(Color.connector)
            }
    }

    @ViewBuilder private var placeholder: some View {
        if !loaded {
            ProgressView().tint(Color.ink2)
        } else if filtered.isEmpty {
            EmptyState(
                text: failed
                    ? String(localized: "Impossible de charger les messages.")
                    : query.isEmpty ? String(localized: "Aucun message.") : String(localized: "Aucun résultat."))
        }
    }

    private var title: String {
        switch scope {
        case .all: String(localized: "Toutes les boîtes")
        case .account(let id): store.account(id)?.name ?? ""
        case .mailbox(let mailbox): mailbox.title
        }
    }

    private var filtered: [MessageSummary] {
        let words = query.split(separator: " ").map(String.init)
        guard !words.isEmpty else { return messages }
        return messages.filter { message in
            let text = [message.sender, message.fromEmail ?? "", message.subject ?? "", message.snippet ?? ""]
                .joined(separator: " ")
            return words.allSatisfy { text.localizedStandardContains($0) }
        }
    }

    // MARK: Actions

    private func load() async {
        let store = self.store
        let model = self.model
        if let sample = store.sample {
            messages = sample.messages
            loaded = true
            return
        }
        do {
            try await store.loadAccounts()
            let sources: [(String, String)] =
                switch scope {
                case .all: store.accounts.map { ($0.id, "INBOX") }
                case .account(let id): [(id, "INBOX")]
                case .mailbox(let mailbox): [(mailbox.accountId, mailbox.path)]
                }
            let client = store.client
            let lists = try await withThrowingTaskGroup(of: [MessageSummary].self) { group in
                for (account, path) in sources {
                    group.addTask { try await client.messages(accountId: account, mailboxPath: path) }
                }
                var all: [MessageSummary] = []
                for try await list in group { all += list }
                return all
            }
            messages = lists.sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
            failed = false
        } catch is CancellationError {
            return
        } catch {
            guard model.failure(error) != nil else { return }
            failed = true
        }
        loaded = true
    }

    /// Asks the server to sync, then reads the list again.
    private func sync() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else { return }
        do {
            switch scope {
            case .all: try await store.client.syncNow()
            case .account(let id): try await store.client.syncNow(accountId: id)
            case .mailbox(let mailbox): try await store.client.syncNow(accountId: mailbox.accountId)
            }
        } catch PlimailError.rejected(let reason, _) where reason == "tooManyRequests" {
            store.show(String(localized: "Synchronisation déjà demandée. Réessayez dans un instant."))
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
        await load()
    }

    private func update(_ id: String, _ change: (inout MessageSummary) -> Void) {
        guard let index = messages.firstIndex(where: { $0.id == id }) else { return }
        change(&messages[index])
    }

    private func setRead(_ id: String, _ read: Bool, sendToServer: Bool = false) {
        let store = self.store
        let model = self.model
        update(id) { $0.isRead = read }
        guard sendToServer, store.sample == nil else { return }
        Task {
            do {
                try await store.client.setRead(messageId: id, read)
            } catch {
                update(id) { $0.isRead = !read }
                if let message = model.failure(error) { store.show(message, isError: true) }
            }
        }
    }

    /// Takes the message out of the list at once; the server gets the archive or delete when the toast goes.
    private func remove(_ message: MessageSummary, _ removal: Removal) {
        guard let index = messages.firstIndex(where: { $0.id == message.id }) else { return }
        messages.remove(at: index)
        let permanent = removal == .trash && scope.deletesPermanently
        let text: String =
            switch removal {
            case .archive: String(localized: "Message archivé")
            case .trash:
                permanent ? String(localized: "Message supprimé définitivement") : String(localized: "Message placé dans la corbeille")
            }
        // The commit runs after the toast, maybe once this view is gone: it holds the store and the model, not
        // the environment. A failure puts the message back in the list.
        let store = self.store
        let model = self.model
        let list = $messages
        let putBack: @MainActor () -> Void = { list.wrappedValue.insert(message, at: min(index, list.wrappedValue.count)) }
        store.show(
            text,
            undo: putBack,
            commit: {
                guard store.sample == nil else { return }
                do {
                    switch removal {
                    case .archive:
                        if try await store.client.archive(messageIds: [message.id]).isEmpty {
                            putBack()
                            store.show(String(localized: "Ce compte n'a pas de dossier Archives."), isError: true)
                        }
                    case .trash:
                        try await store.client.delete(messageId: message.id)
                    }
                } catch {
                    putBack()
                    if let text = model.failure(error) { store.show(text, isError: true) }
                }
            })
    }
}

struct MessageRow: View {
    let message: MessageSummary
    let index: Int
    let showsPreview: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            InitialAvatar(
                initial: message.senderInitial, background: index.isMultiple(of: 2) ? Color.selected : Color.lineStrong
            )
            .overlay(alignment: .leading) {
                if !message.isRead {
                    Circle().fill(Color.info).frame(width: 8, height: 8).offset(x: -6)
                        .accessibilityLabel("Non lu")
                }
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(message.sender)
                        .font(.system(size: 15, weight: weight))
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if message.isStarred {
                        Image(systemName: "star.fill").font(.system(size: 11)).foregroundStyle(Color.ink2)
                            .accessibilityLabel("Suivi")
                    }
                    if message.hasAttachments {
                        Image(systemName: "paperclip").font(.system(size: 12)).foregroundStyle(Color.ink2)
                            .accessibilityLabel("Pièce jointe")
                    }
                    if let date = message.date {
                        Text(date.listLabel).font(.system(size: 13)).foregroundStyle(Color.ink2)
                    }
                }
                Text(message.subject?.isEmpty == false ? message.subject! : String(localized: "(sans objet)"))
                    .font(.system(size: 14, weight: weight))
                    .foregroundStyle(Color.inkBody)
                    .lineLimit(1)
                if showsPreview, let snippet = message.snippet, !snippet.isEmpty {
                    Text(snippet)
                        .font(.system(size: 13))
                        .foregroundStyle(Color.ink2)
                        .lineLimit(1)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Color.canvas)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private var weight: Font.Weight { message.isRead ? .regular : .semibold }
}

extension View {
    /// A row of a plain list drawn edge to edge on the canvas, without the list's own separator.
    func listRowStyle() -> some View {
        listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            .listRowBackground(Color.canvas)
    }
}

extension Mailbox {
    var title: String {
        switch role {
        case .inbox: String(localized: "Boîte de réception")
        case .sent: String(localized: "Envoyés")
        case .drafts: String(localized: "Brouillons")
        case .archive: String(localized: "Archives")
        case .junk: String(localized: "Indésirables")
        case .trash: String(localized: "Corbeille")
        case .other: name
        }
    }
}

extension [Mailbox] {
    /// The special mailboxes first, in the order of the mockup, then the others by name.
    func sortedForDisplay() -> [Mailbox] {
        let order: [Mailbox.Role] = [.inbox, .drafts, .sent, .archive, .junk, .trash, .other]
        return sorted {
            let (a, b) = (order.firstIndex(of: $0.role) ?? 99, order.firstIndex(of: $1.role) ?? 99)
            return a != b ? a < b : $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }
}

#Preview("Courrier") {
    InboxView().previewEnvironment()
}

#Preview("Ligne") {
    VStack(spacing: 0) {
        ForEach(Array(SampleData.preview.messages.prefix(3).enumerated()), id: \.element.id) { index, message in
            MessageRow(message: message, index: index, showsPreview: true)
        }
    }
    .background(Color.canvas)
}
