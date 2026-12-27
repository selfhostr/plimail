import PlimailKit
import SwiftUI

/// ios-mockups/Menu.png, full screen: "Toutes les boîtes", then every account (its colour dot) with its mailboxes and
/// their unread count, the folders the user left out of sync under "Dossiers masqués", a red dot only when the
/// account's sync failed. Réglages is in the profile sheet (the avatar of the tabs), no longer here.
struct MailboxesSheet: View {
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Binding var scope: MailScope
    var onNewsletters: () -> Void = {}
    @State private var mailboxes: [String: [Mailbox]] = [:]
    @State private var loading = true
    /// The accounts whose folders could not be read, from the server or this phone.
    @State private var failedAccounts: Set<String> = []
    @State private var showingHidden: Set<String> = []
    @State private var naming: NameRequest?
    @State private var nameText = ""
    @State private var deleting: Mailbox?
    @State private var moving: Mailbox?
    @State private var markingRead: Mailbox?
    @State private var showingScheduled = false
    /// What the last folder change says: the toast of the app is behind this sheet.
    @State private var notice: Notice?

    /// « Nouveau dossier » / « Nouveau sous-dossier » (`parent`) or « Renommer » (`rename`).
    struct NameRequest: Identifiable {
        let id = UUID()
        var accountId: String
        var parent: Mailbox?
        var rename: Mailbox?
    }

    struct Notice: Identifiable {
        let id = UUID()
        var text: String
        var isError = false
        var undo: (@MainActor () -> Void)?
    }


    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 0) {
                // ios-mockups/Menu.png: a full screen, the close button on the margin, the title next to it.
                HStack(spacing: 0) {
                    IconButton(symbol: "xmark", label: String(localized: "Fermer")) { dismiss() }
                        .accessibilityIdentifier("doneButton")
                    Text("Boîtes")
                        .plimailFont(22, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .padding(.leading, 4)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 4)
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        MenuRow(
                            title: String(localized: "Toutes les boîtes"), symbol: "tray", count: allUnread,
                            selected: scope == .all, identifier: "allMailboxes"
                        ) { choose(.all) }
                        if let promotions = store.promotions {
                            if promotions.showsEntry {
                                MenuRow(
                                    title: String(localized: "Promotions"), symbol: "megaphone", count: promotions.unread,
                                    selected: scope == .promotions, identifier: "promotionsBox"
                                ) { choose(.promotions) }
                            }
                            MenuRow(
                                title: String(localized: "Newsletters"), symbol: "newspaper", count: nil, selected: false,
                                identifier: "newslettersBox"
                            ) {
                                onNewsletters()
                                dismiss()
                            }
                        }
                        MenuRow(
                            title: ScheduledText.title.text, symbol: "clock", count: nil, selected: false, identifier: "scheduledMails"
                        ) { showingScheduled = true }
                        ForEach(store.accounts) { account in
                            accountSection(account)
                        }
                        if !store.labels.isEmpty {
                            Text("Étiquettes")
                                .plimailFont(13, weight: .medium)
                                .foregroundStyle(Color.ink2)
                                .padding(.horizontal, 20)
                                .padding(.top, 20)
                                .padding(.bottom, 4)
                                .accessibilityAddTraits(.isHeader)
                            ForEach(store.labels) { label in
                                MenuRow(
                                    title: label.name, symbol: "tag", count: nil, selected: scope == .label(label),
                                    identifier: "label-\(label.name)"
                                ) { choose(.label(label)) }
                            }
                        }
                    }
                    .padding(.top, 8)
                    .padding(.bottom, 16)
                }
            }
            .background(Color.canvas.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
        }
        .foregroundStyle(Color.ink)
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
        .task { await load() }
        .task { await store.loadLabels() }
        .task { await store.loadPromotions() }
        .safeAreaInset(edge: .bottom) { noticeBar }
        .alert(
            nameTitle, isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })
        ) {
            TextField("Nom", text: $nameText)
                .textInputAutocapitalization(.sentences)
            Button(naming?.rename == nil ? String(localized: "Créer") : String(localized: "Renommer")) { Task { await submitName() } }
            Button("Annuler", role: .cancel) {}
        } message: {
            if naming?.rename == nil { Text("Pour créer plusieurs niveaux d'un coup, séparez-les par une barre oblique : Projets/2027.") }
        }
        .themedConfirmation(
            deleteTitle, isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            message: deleteMessage
        ) {
            let folder = deleting
            return [
                MenuAction(title: String(localized: "Supprimer le dossier"), role: .destructive, identifier: "confirmDeleteFolder") {
                    if let folder { Task { await confirmDelete(folder) } }
                }
            ]
        }
        .themedConfirmation(
            String(localized: "Marquer tous les messages de « \(markingRead?.title ?? "") » comme lus ?"),
            isPresented: Binding(get: { markingRead != nil }, set: { if !$0 { markingRead = nil } }),
            message: String(localized: "Cela concerne tous les messages du dossier, y compris ceux qui ne sont pas affichés.")
        ) {
            let folder = markingRead
            return [
                MenuAction(title: String(localized: "Tout marquer comme lu"), identifier: "confirmMarkAllRead") {
                    if let folder { Task { await confirmMarkAllRead(folder) } }
                }
            ]
        }
        .sheet(isPresented: $showingScheduled) {
            // A mail taken back opens in the composer, which these screens would cover.
            ScheduledMailsView { dismiss() }
        }
        .sheet(item: $moving) { folder in
            MoveFolderSheet(folder: folder, list: mailboxes[folder.accountId] ?? [], email: store.account(folder.accountId)?.email ?? "") {
                target in
                Task { await move(folder, to: target) }
            }
        }
    }

    @ViewBuilder private var noticeBar: some View {
        if let notice {
            HStack {
                Text(notice.text)
                    .plimailFont(14)
                    .foregroundStyle(notice.isError ? Color.warningInk : Color.ink)
                    .accessibilityIdentifier("folderNotice")
                Spacer()
                if let undo = notice.undo {
                    Button("Annuler") {
                        self.notice = nil
                        undo()
                    }
                    .plimailFont(15, weight: .medium)
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .background(Color.surface)
            .overlay(alignment: .top) { RowDivider() }
            .task(id: notice.id) {
                try? await Task.sleep(for: .seconds(notice.undo == nil ? 4 : 8))
                if self.notice?.id == notice.id { self.notice = nil }
            }
        }
    }

    private var nameTitle: String {
        if let rename = naming?.rename { return String(localized: "Renommer « \(rename.title) »") }
        if let parent = naming?.parent { return String(localized: "Nouveau sous-dossier de « \(parent.title) »") }
        return String(localized: "Nouveau dossier")
    }

    private var deleteTitle: String {
        String(localized: "Supprimer le dossier « \(deleting?.title ?? "") » ?")
    }

    private var deleteMessage: String {
        guard let deleting else { return "" }
        let subfolders = FolderRules.subfolders(mailboxes[deleting.accountId] ?? [], of: deleting)
        let base = String(localized: "Le dossier et ses mails sont effacés du serveur, sans retour possible.")
        return subfolders > 0 ? base + " " + String(localized: "Ses \(subfolders) sous-dossiers restent.") : base
    }

    private func accountSection(_ account: MailAccount) -> some View {
        let all = mailboxes[account.id] ?? []
        let shown = all.filter { !$0.isHidden }
        let hidden = all.filter(\.isHidden)
        return VStack(alignment: .leading, spacing: 0) {
            // The account heads its folders: bigger and darker than the rows under it.
            HStack(spacing: 10) {
                Circle().fill(Color(accountHex: account.color) ?? Color.info).frame(width: 12, height: 12)
                Text(account.email)
                    .plimailFont(17, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                Spacer()
                if account.hasError {
                    Circle().fill(Color.warning).frame(width: 8, height: 8)
                        .accessibilityLabel(account.syncStatus?.lastErrorReason?.text ?? String(localized: "Erreur de connexion"))
                        .accessibilityIdentifier("accountError-\(account.initials)")
                }
                Button { ask(NameRequest(accountId: account.id)) } label: {
                    Image(systemName: "plus").plimailFont(14).foregroundStyle(Color.ink2).frame(width: 44, height: 28)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Nouveau dossier")
                .accessibilityIdentifier("newFolder-\(account.initials)")
                .padding(.trailing, -12)
            }
            .padding(.horizontal, 20)
            .padding(.top, 20)
            .padding(.bottom, 4)
            if all.isEmpty, loading || failedAccounts.contains(account.id) {
                Group {
                    if loading {
                        ProgressView().tint(Color.ink2)
                    } else {
                        Text("Impossible de charger les dossiers de ce compte.")
                            .plimailFont(14)
                            .foregroundStyle(Color.ink2)
                    }
                }
                .padding(.horizontal, 20)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            }
            ForEach(shown + (showingHidden.contains(account.id) ? hidden : [])) { mailbox in
                MenuRow(
                    title: Self.menuTitle(mailbox), symbol: Self.symbol(mailbox.role), count: mailbox.unreadCount,
                    selected: scope == .mailbox(mailbox), identifier: "mailbox-\(account.name)-\(mailbox.path)",
                    quiet: true
                ) { choose(.mailbox(mailbox)) }
                .themedContextMenu {
                    var first = [
                        MenuAction(
                            title: String(localized: "Tout marquer comme lu…"), symbol: "envelope.open",
                            identifier: "markAllRead-\(mailbox.path)"
                        ) { markingRead = mailbox },
                        MenuAction(title: String(localized: "Nouveau sous-dossier"), symbol: "folder.badge.plus") {
                            ask(NameRequest(accountId: account.id, parent: mailbox))
                        },
                    ]
                    // INBOX and the special folders keep their place and their name: only the others can change.
                    guard FolderRules.isOwn(mailbox) else { return [MenuSection(mailbox.title, first)] }
                    first += [
                        MenuAction(title: String(localized: "Renommer"), symbol: "pencil") {
                            ask(NameRequest(accountId: account.id, rename: mailbox))
                        },
                        MenuAction(title: String(localized: "Déplacer vers…"), symbol: "folder") { moving = mailbox },
                    ]
                    return [
                        MenuSection(mailbox.title, first),
                        MenuSection([
                            MenuAction(title: String(localized: "Supprimer le dossier…"), symbol: "trash", role: .destructive) {
                                deleting = mailbox
                            }
                        ]),
                    ]
                }
            }
            if !hidden.isEmpty {
                Button {
                    if showingHidden.contains(account.id) {
                        showingHidden.remove(account.id)
                    } else {
                        showingHidden.insert(account.id)
                    }
                } label: {
                    HStack {
                        Text(
                            showingHidden.contains(account.id)
                                ? String(localized: "Masquer les dossiers masqués")
                                : String(localized: "Dossiers masqués (\(hidden.count))"))
                        Spacer()
                    }
                    .plimailFont(14)
                    .foregroundStyle(Color.ink2)
                    .padding(.horizontal, 20)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("hiddenMailboxes-\(account.initials)")
            }
        }
    }

    /// The short names of the menu ("Réception", "Spam"); the list's title keeps the long ones.
    private static func menuTitle(_ mailbox: Mailbox) -> String {
        switch mailbox.role {
        case .inbox: String(localized: "Réception")
        case .archive: String(localized: "Archive")
        case .junk: String(localized: "Spam")
        default: mailbox.title
        }
    }

    /// The folder's glyph: the mailbox of the mockup's menu.
    private static func symbol(_ role: Mailbox.Role) -> String {
        switch role {
        case .inbox: "tray"
        case .drafts: "square.and.pencil"
        case .sent: "paperplane"
        case .archive: "archivebox"
        case .junk: "exclamationmark.triangle"
        case .trash: "trash"
        case .other: "folder"
        }
    }

    private var allUnread: Int? {
        let inboxes = store.accounts.compactMap { mailboxes[$0.id]?.first { $0.role == .inbox }?.unreadCount }
        return inboxes.isEmpty ? nil : inboxes.reduce(0, +)
    }

    private func choose(_ next: MailScope) {
        scope = next
        dismiss()
    }

    // MARK: Folders

    private func ask(_ request: NameRequest) {
        nameText = request.rename.map(FolderRules.leaf) ?? ""
        naming = request
    }

    private func submitName() async {
        guard let request = naming else { return }
        let store = self.store
        if let error = FolderRules.nameError(nameText) {
            let text: String =
                switch error {
                case .empty: String(localized: "Donnez un nom au dossier.")
                case .tooLong: String(localized: "Le nom ne doit pas dépasser 255 caractères.")
                case .invalid: String(localized: "Le nom contient un caractère invisible.")
                }
            notice = Notice(text: text, isError: true)
            return
        }
        let name = nameText.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            if let folder = request.rename {
                let newPath = try await store.client.renameFolder(accountId: request.accountId, path: folder.path, newName: name)
                follow(folder, to: newPath, name: name)
            } else {
                _ = try await store.client.createFolder(accountId: request.accountId, name: name, parentPath: request.parent?.path)
                notice = Notice(text: String(localized: "Dossier « \(name) » créé."))
            }
            await reload(request.accountId)
        } catch {
            notice = Notice(
                text: failureText(
                    error, fallback: request.rename == nil
                        ? String(localized: "Le dossier n'a pas pu être créé.") : String(localized: "Le dossier n'a pas pu être renommé.")),
                isError: true)
        }
    }

    private func confirmMarkAllRead(_ folder: Mailbox) async {
        markingRead = nil
        guard store.requireOnline() else { return }
        let store = self.store
        do {
            if store.sample == nil { try await store.client.markAllRead(accountId: folder.accountId, folder: folder.path) }
            if let index = mailboxes[folder.accountId]?.firstIndex(where: { $0.id == folder.id }) {
                mailboxes[folder.accountId]?[index].unreadCount = 0
            }
            // The open list reads again, and the app badge follows.
            store.mailChanged()
            if store.sample == nil { await PushCenter.shared.refreshBadge(client: store.client) }
            notice = Notice(text: String(localized: "Dossier « \(folder.title) » marqué comme lu."))
        } catch {
            notice = Notice(text: failureText(error, fallback: String(localized: "Le dossier n'a pas pu être marqué comme lu.")), isError: true)
        }
    }

    private func confirmDelete(_ folder: Mailbox) async {
        let store = self.store
        do {
            try await store.client.deleteFolder(accountId: folder.accountId, path: folder.path)
            if case .mailbox(let shown) = scope, shown.accountId == folder.accountId, shown.path == folder.path {
                scope = .all
            }
            notice = Notice(text: String(localized: "Dossier « \(folder.title) » supprimé."))
            await reload(folder.accountId)
        } catch {
            notice = Notice(text: failureText(error, fallback: String(localized: "Le dossier n'a pas pu être supprimé.")), isError: true)
        }
    }

    private func move(_ folder: Mailbox, to target: String?) async {
        let store = self.store
        let before = mailboxes[folder.accountId] ?? []
        do {
            let newPath = try await store.client.moveFolder(accountId: folder.accountId, path: folder.path, parentPath: target)
            follow(folder, to: newPath, name: folder.name)
            if newPath != folder.path {
                let back = FolderRules.currentParent(before, folder)
                let moved = Mailbox(
                    id: folder.id, accountId: folder.accountId, path: newPath, name: folder.name, role: folder.role,
                    delimiter: folder.delimiter)
                notice = Notice(
                    text: String(localized: "« \(folder.title) » déplacé."),
                    undo: { Task { await self.moveBack(moved, to: back, original: folder) } })
            }
            await reload(folder.accountId)
        } catch {
            await reload(folder.accountId)
            notice = Notice(text: failureText(error, fallback: String(localized: "Le dossier n'a pas pu être déplacé.")), isError: true)
        }
    }

    private func moveBack(_ moved: Mailbox, to parent: String?, original: Mailbox) async {
        do {
            let path = try await store.client.moveFolder(accountId: moved.accountId, path: moved.path, parentPath: parent)
            follow(moved, to: path, name: original.name)
            await reload(moved.accountId)
        } catch {
            notice = Notice(text: failureText(error, fallback: String(localized: "Le dossier n'a pas pu être déplacé.")), isError: true)
        }
    }

    /// The list shows the folder where it is now when it was the one open.
    private func follow(_ folder: Mailbox, to newPath: String, name: String) {
        guard case .mailbox(let shown) = scope, shown.accountId == folder.accountId else { return }
        if shown.path == folder.path {
            var next = shown
            next.path = newPath
            next.name = name
            scope = .mailbox(next)
        }
    }

    private func reload(_ accountId: String) async {
        if let list = try? await store.client.mailboxes(accountId: accountId) { mailboxes[accountId] = list.sortedForDisplay() }
    }

    /// The server's reason in words (`code` of `mail.moveFolder`), else `fallback`.
    private func failureText(_ error: any Error, fallback: String) -> String {
        switch error {
        case PlimailError.rejected("protected", _):
            return String(localized: "Les dossiers spéciaux (Réception, Envoyés, Brouillons, Corbeille, Indésirables, Archives) restent à leur place.")
        case PlimailError.rejected("into_itself", _):
            return String(localized: "Un dossier ne peut pas aller dans lui-même ni dans un de ses sous-dossiers.")
        case PlimailError.rejected("exists", _):
            return String(localized: "Un dossier de ce nom existe déjà à cet endroit.")
        case PlimailError.rejected("no_hierarchy", _):
            return String(localized: "Ce serveur ne gère pas les sous-dossiers.")
        case PlimailError.rejected("not_found", _):
            return String(localized: "Ce dossier n'existe plus. La liste a été rechargée.")
        case is URLError:
            return String(localized: "Le serveur ne répond pas. Rien n'a été modifié.")
        default:
            return fallback
        }
    }

    private func load() async {
        let store = self.store
        if let sample = store.sample {
            mailboxes = sample.mailboxes
            loading = false
            return
        }
        // Every account at once: one slow server does not hold back the others.
        await withTaskGroup(of: (String, [Mailbox]?).self) { group in
            for account in store.accounts {
                group.addTask { (account.id, try? await store.mailboxes(accountId: account.id)) }
            }
            for await (id, list) in group {
                if let list {
                    mailboxes[id] = list.sortedForDisplay()
                    failedAccounts.remove(id)
                } else {
                    failedAccounts.insert(id)
                }
            }
        }
        loading = false
    }
}

/// A row of the menu: 44 pt, the glyph, the name, the unread count; the open one on a rounded fill.
private struct MenuRow: View {
    let title: String
    let symbol: String?
    let count: Int?
    let selected: Bool
    let identifier: String
    /// A folder row: the glyph grey, as in the mockup; "Toutes les boîtes" keeps the ink.
    var quiet = false
    let action: () -> Void

    // A tap gesture rather than a Button: a Button would also fire at the end of the long press that opens the
    // folder's menu (themedContextMenu).
    var body: some View {
        Group {
            HStack(spacing: 12) {
                if let symbol {
                    Image(systemName: symbol).plimailFont(17)
                        .foregroundStyle(quiet && !selected ? Color.ink2 : Color.ink).frame(width: 20)
                }
                Text(title).plimailFont(15, weight: selected ? .semibold : .regular).foregroundStyle(Color.ink)
                Spacer()
                if let count, count > 0 {
                    Text("\(count)").plimailFont(13).foregroundStyle(Color.ink2)
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 44)
            .background(selected ? Color.selected : Color.clear, in: RoundedRectangle(cornerRadius: 10))
            .padding(.horizontal, 8)
            .contentShape(Rectangle())
        }
        .onTapGesture(perform: action)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { action() }
        .accessibilityIdentifier(identifier)
    }
}

/// Where a folder can go: the top of its account, or under a folder the server would accept.
private struct MoveFolderSheet: View {
    let folder: Mailbox
    let list: [Mailbox]
    let email: String
    let onPick: (String?) -> Void
    @Environment(\.dismiss) private var dismiss

    private var targets: [Mailbox] { list.filter { FolderRules.check(list, folder, to: $0.path) == .ok } }

    var body: some View {
        NavigationStack {
            List {
                if FolderRules.check(list, folder, to: nil) == .ok {
                    Button { pick(nil) } label: { Text("Racine de \(email)").frame(minHeight: 44, alignment: .leading) }
                        .accessibilityIdentifier("moveToRoot")
                }
                ForEach(targets) { target in
                    Button { pick(target.path) } label: { Text(target.title).frame(minHeight: 44, alignment: .leading) }
                        .accessibilityIdentifier("moveTo-\(target.path)")
                }
                if targets.isEmpty, FolderRules.check(list, folder, to: nil) != .ok {
                    Text("Aucun autre dossier ne peut le recevoir.").foregroundStyle(Color.ink2)
                }
            }
            .navigationTitle("Déplacer « \(folder.title) » vers")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annuler") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func pick(_ path: String?) {
        dismiss()
        onPick(path)
    }
}

#Preview("Boîtes") {
    MailboxesSheet(scope: .constant(.all)).previewEnvironment()
}
