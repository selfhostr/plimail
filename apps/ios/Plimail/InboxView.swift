import PlimailKit
import PlimailPush
import PlimailWidgetData
import SwiftUI
import UIKit

/// What the mail list shows: every account's inbox, one account's inbox, or one mailbox.
enum MailScope: Hashable {
    case all
    case account(String)
    case mailbox(Mailbox)
    /// Every message that holds the label, in every account.
    case label(MailLabel)

    /// The lists that keep a conversation's mails together: a folder and the unified inbox. Search, the drafts, the
    /// trash, the snoozed mail and a label's list stay flat, one mail per row.
    var keepsConversations: Bool {
        switch self {
        case .all, .account: true
        case .label: false
        case .mailbox(let mailbox):
            mailbox.role != .trash && mailbox.role != .drafts && mailbox.path.lowercased() != "snoozed"
        }
    }

    /// Where a delete is permanent: the Trash and the Drafts.
    var deletesPermanently: Bool {
        if case .mailbox(let mailbox) = self { return mailbox.role == .trash || mailbox.role == .drafts }
        return false
    }
}

/// The view the user left, kept between launches without a setting (`SavedMailView`).
enum StartScope {
    static func save(_ scope: MailScope) {
        let saved: SavedMailView =
            switch scope {
            case .all, .label: .all
            case .account(let id): .account(id)
            case .mailbox(let mailbox): .mailbox(accountId: mailbox.accountId, path: mailbox.path)
            }
        saved.save(to: .standard)
    }

    /// The saved view if its account still exists; else the first account's inbox.
    @MainActor static func restore(
        accounts: [MailAccount], mailboxes: (String) async -> [Mailbox]?
    ) async -> MailScope {
        let fallback = MailScope.account(accounts[0].id)
        let known = { (id: String) in accounts.contains { $0.id == id } }
        switch SavedMailView.load(from: .standard) {
        case .all?:
            return .all
        case .account(let accountId)?:
            return known(accountId) ? .account(accountId) : fallback
        case .mailbox(let accountId, let path)?:
            guard known(accountId) else { return fallback }
            let boxes = await mailboxes(accountId) ?? []
            if let box = boxes.first(where: { $0.path == path }) { return .mailbox(box) }
            return .account(accountId)
        case nil:
            return fallback
        }
    }
}

/// How a message leaves the list.
enum Removal: Equatable {
    case archive
    case trash
    case move(Mailbox)
    /// Set aside in the Snoozed folder until then (`mail.snooze`).
    case snooze(Date)
    /// Brought back from the Snoozed folder now (`mail.unsnooze`).
    case wake
    /// Reported as spam (`mail.markSpam`): the server moves it to Junk.
    case spam
    /// "Pas indésirable" (`mail.markHam`): the server moves it back to the inbox.
    case notSpam
}

/// ios-mockups/Main.png: the burger, the title, the assistant and the search on the top line, where the list is (over
/// every mailbox, with the account chips), the messages in one list, "Nouveau message". All that is above the list hides
/// while it is read downward (`ShellPage`). Search is its own screen (`searchScreen`). Swipe right: read or unread; left: archive, and all the way:
/// trash, both with "Annuler" in the toast. Pull down: sync. The list reads page after page as it scrolls; the
/// search asks the server (the loaded list filters at once while it answers). A draft opens in the composer.
/// Offline, the list is the one this phone kept (`MailCache`), under a "Hors ligne" line, and is read again once
/// the network is back.
struct InboxView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var scope = MailScope.all
    /// The list opened on the view the user left (`StartScope`) before its first load.
    @State private var startApplied = false
    @State private var feed = MessageFeed(sources: [])
    @State private var query = ""
    /// The server's answer to `query`; nil while not searching.
    @State private var results: [MessageSummary]?
    @State private var loaded = false
    @State private var failed = false
    @State private var showingMailboxes = false
    @State private var showingAI = false
    @State private var showingContacts = false
    @State private var showingNewsletters = false
    /// Chosen in the mailbox list: the page opens once that cover has gone.
    @State private var wantsNewsletters = false
    @State private var searching = false
    @State private var searchFilter = SearchFilter.all
    /// Where the search looks; nil for the default of the list on screen (every folder of its account).
    @State private var searchPlace: SearchPlace?
    @State private var recents = UserDefaults.standard.stringArray(forKey: AccountTraces.recentSearches) ?? []
    @FocusState private var searchFocused: Bool
    /// The search was just asked for: its keyboard comes with it.
    @State private var wantsSearchKeyboard = false
    @State private var assistant = AIAvailability.shared
    @Environment(ShellPage.self) private var page: ShellPage?
    @State private var opening: String?
    @State private var path: [MessageSummary] = []
    /// The long-press selection: nil when not selecting.
    @State private var selection: Set<String>?
    @State private var confirmingMarkAll = false
    @State private var movingSelection = false
    @State private var labellingSelection = false
    @State private var moveTarget: Mailbox?
    /// The conversations whose « Voir les N autres » was pressed.
    @State private var expanded: Set<String> = []
    /// The mails the list has drawn: one stays in its frame though it is read since, so that a row never folds away
    /// under a finger and the next swipe lands on another mail.
    @State private var drawn: Set<String> = []

    /// The list was read once, or the app has been away: coming to the front then reads it again. Not at a launch, whose
    /// first read is under way when iOS says the app is active.
    @State private var readsOnReturn = false

    init() {}

    /// The list the phone kept, from the first frame on.
    init(opening: MailCache.Opening?) {
        guard let opening else { return }
        _startApplied = State(initialValue: true)
        let scope: MailScope =
            switch opening.view {
            case .all: .all
            case .account(let id): .account(id)
            case .mailbox(let mailbox): .mailbox(mailbox)
            }
        _scope = State(initialValue: scope)
        guard var feed = opening.feed else { return }
        if !(opening.conversationsTogether && scope.keepsConversations) { feed.messages = feed.messages.map(\.standalone) }
        _feed = State(initialValue: feed)
        _loaded = State(initialValue: true)
    }

    /// Messages per page; the UI test passes `-pageSize 3` to read several pages from its fixtures.
    private static var pageSize: Int {
        let size = UserDefaults.standard.integer(forKey: "pageSize")
        return size > 0 ? size : 50
    }

    /// The chips of the search screen: they narrow the answers on screen.
    enum SearchFilter: Hashable {
        case all, unread, attachments
    }

    private struct LoadKey: Equatable {
        let scope: MailScope
        let revision: Int
        /// Réglages › Garder les conversations ensemble: the list is read again, as the other shape.
        let together: Bool
    }

    private struct SearchKey: Equatable {
        let query: String
        let place: SearchPlace
    }

    /// The account of the list on screen; nil for the unified list and a label, which span every account.
    private var scopeAccountId: String? {
        switch scope {
        case .all, .label: nil
        case .account(let id): id
        case .mailbox(let mailbox): mailbox.accountId
        }
    }

    private var effectivePlace: SearchPlace { searchPlace ?? .standard(accountId: scopeAccountId) }

    /// Every message loaded (search results aside).
    private var messages: [MessageSummary] {
        get { feed.messages }
        nonmutating set { feed.messages = newValue }
    }

    /// The top line and the chips give way while the list is read downward, and always during a selection.
    private var showsHeader: Bool { selection != nil || !(page?.scrolledDown ?? false) }

    var body: some View {
        NavigationStack(path: $path) {
            ZStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 0) {
                    if showsHeader {
                        header
                            .transition(.move(edge: .top).combined(with: .opacity))
                    }
                    list
                }
                if searching {
                    searchScreen.transition(.opacity)
                }
            }
            .animation(.easeInOut(duration: 0.22), value: showsHeader)
            .animation(.easeOut(duration: 0.15), value: searching)
            .background(Color.canvas.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let chosen = selection { selectionBar(chosen) }
            }
            .overlay(alignment: .bottomTrailing) {
                if selection == nil, !searching {
                    FloatingButton(label: String(localized: "Nouveau message")) {
                        store.write()
                    }
                    .accessibilityIdentifier("composeButton")
                }
            }
            // Left to the field, the keyboard opens by itself when the results come back from under the mail.
            .onChange(of: path.isEmpty) { _, isEmpty in if !isEmpty { searchFocused = false } }
            .coversShellBar(!path.isEmpty || searching || selection != nil || showingContacts || showingNewsletters)
            // No button sets it for now. A sheet: pushed here, the conversation sometimes made the stack lay itself out without end.
            .sheet(isPresented: $showingAI) { AssistantSheet() }
            .navigationDestination(isPresented: $showingContacts) { ContactsView() }
            .navigationDestination(isPresented: $showingNewsletters) { NewslettersView() }
            .navigationTitle("Courrier")
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: MessageSummary.self) { message in
                ReadView(
                    summary: message,
                    conversation: ConversationLayout.key(message).map { key in
                        feed.messages.filter { ConversationLayout.key($0) == key }.sorted {
                            ($0.date ?? .distantPast) > ($1.date ?? .distantPast)
                        }
                    } ?? [],
                    scope: scope,
                    onRead: { id, read in setRead(id, read) },
                    onStar: { id, starred in update(id) { $0.isStarred = starred } },
                    onRemove: { message, removal in remove(message, removal) })
            }
        }
        .tint(Color.ink)
        .task(id: LoadKey(scope: scope, revision: store.revision, together: together)) { await load() }
        .task(id: SearchKey(query: query, place: effectivePlace)) { await search() }
        .task(id: store.revision) { await store.loadLabels() }
        .sheet(isPresented: $labellingSelection) {
            let targets = selectedMessages
            LabelPickerSheet(current: targets.map { $0.labels ?? [] }) { add, remove in
                applyLabels(targets, add: add, remove: remove)
            }
        }
        .task(id: PushCenter.shared.opening) { await openPushed() }
        .onChange(of: feed.messages) {
            store.remember(feed)
            store.keepAhead()
        }
        .onChange(of: scope) { _, next in if startApplied { StartScope.save(next) } }
        .onChange(of: Connectivity.shared.isOnline) { _, online in
            if online { store.mailChanged() }
        }
        // "Marquer comme lu" from a notification: the row follows at once, and everything is read again on return.
        .onReceive(NotificationCenter.default.publisher(for: MailReadEvent.name)) { note in
            if let id = MailReadEvent.messageId(note) { update(id) { $0.isRead = true } }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { readsOnReturn = true }
            if phase == .active, readsOnReturn, store.sample == nil { store.mailChanged() }
        }
        // A read, a star, labels or a reply changed on another device (or here): the rows follow without a new read.
        .onChange(of: store.flagsRevision) {
            for change in store.liveFlags {
                update(change.id) { $0.apply(change) }
            }
        }
        .fullScreenCover(
            isPresented: $showingMailboxes,
            onDismiss: {
                if wantsNewsletters {
                    wantsNewsletters = false
                    showingNewsletters = true
                }
            }
        ) {
            MailboxesSheet(scope: $scope) { wantsNewsletters = true }
        }
        .sheet(
            isPresented: $movingSelection,
            onDismiss: {
                if let target = moveTarget {
                    moveTarget = nil
                    removeSelection(.move(target))
                }
            }
        ) {
            if let first = selectedMessages.first {
                MoveSheet(accountId: first.accountId, currentPath: currentPath) { moveTarget = $0 }
            }
        }
        .onChange(of: scope) {
            selection = nil
            expanded = []
            drawn = []
        }
        .onChange(of: together) { expanded = [] }
        .onChange(of: shownIds) { drawn.formUnion(shownIds) }
        .themedConfirmation(
            String(localized: "Marquer tous les messages de « \(title) » comme lus ?"), isPresented: $confirmingMarkAll,
            message: String(localized: "Cela concerne tous les messages du dossier, y compris ceux qui ne sont pas affichés.")
        ) {
            [MenuAction(title: String(localized: "Tout marquer comme lu"), identifier: "confirmMarkAllRead") { markAllRead() }]
        }
        // A firm tap when a long press starts the selection.
        .sensoryFeedback(trigger: selection != nil) { was, now in
            if !was && now { return SensoryFeedback.impact(weight: .medium) }
            return nil
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let chosen = selection {
                HStack(spacing: 0) {
                    Text(String(localized: "\(chosen.count) sélectionnés"))
                        .plimailFont(22, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                        .padding(.leading, 12)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("listTitle")
                    Spacer(minLength: 0)
                    let selectable = Set(ConversationLayout.selectable(displayed).map(\.id))
                    let everything = !selectable.isEmpty && chosen == selectable
                    Button(everything ? String(localized: "Tout désélectionner") : String(localized: "Tout sélectionner")) {
                        selection = everything ? [] : selectable
                    }
                    .plimailFont(15)
                    .foregroundStyle(Color.info)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("selectAllButton")
                    if !markAllTargets.isEmpty {
                        ThemedMenu(actions: {
                            [
                                MenuAction(
                                    title: String(localized: "Tout marquer comme lu"), symbol: "envelope.open",
                                    identifier: "markAllReadButton"
                                ) { confirmingMarkAll = true }
                            ]
                        }) {
                            Image(systemName: "ellipsis").plimailFont(17).foregroundStyle(Color.info)
                                .frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .accessibilityLabel("Plus d'actions")
                        .accessibilityIdentifier("selectionHeaderMore")
                    }
                    Button("Terminé") { selection = nil }
                        .plimailFont(15)
                        .foregroundStyle(Color.info)
                        .frame(minWidth: 44, minHeight: 44)
                        .padding(.leading, 8)
                        .accessibilityIdentifier("selectionDoneButton")
                        .padding(.trailing, 12)
                }
                .padding(.horizontal, 4)
            } else {
                // The same row as the Agenda's and the Messagerie's: the avatar (the profile sheet), then the title.
                HStack(spacing: 4) {
                    ProfileAvatarButton().padding(.leading, -6)
                    TabHeaderTitle(text: String(localized: "Courrier"), identifier: "mailTitle").padding(.leading, 8)
                    Spacer(minLength: 0)
                }
                .frame(height: 44)
                .padding(.horizontal, 16)
                // One capsule, as in Gmail: the menu, then the search. No title above it: the name of what is
                // shown goes below, small. Pulling the list down syncs, so no sync button.
                SearchCapsule(
                    prompt: String(localized: "Rechercher dans les mails"), text: $query, active: false,
                    focus: $searchFocused, onMenu: { showingMailboxes = true }, onOpen: { searching = true; wantsSearchKeyboard = true },
                    onBack: {},
                    trailing: .init(
                        symbol: "person.2", label: String(localized: "Contacts"), identifier: "contactsButton",
                        action: { showingContacts = true }))
                placeLine
            }
            Group {
                if store.isOffline && store.sample == nil {
                    OfflineBanner()
                } else if failed, !feed.messages.isEmpty {
                    // The list on screen is the one this phone kept: the server did not give a newer one.
                    OfflineBanner(
                        text: "Liste non mise à jour : le serveur n'a pas pu la donner. Tirez pour réessayer.",
                        symbol: "exclamationmark.triangle", identifier: "staleBanner")
                }
            }
            .padding(.horizontal, 16)
            // One mailbox or one folder open: `placeLine` says which, there is nothing left to filter.
            if scope == .all { chips }
        }
        .padding(.bottom, 8)
    }

    /// Under the search, where the list is: the mailbox's colour, then « Boîte de réception » and the mailbox's name, or the
    /// folder's name. A list over every mailbox has no colour.
    private var placeLine: some View {
        let account = scopeAccountId.flatMap { store.account($0) }
        let inbox = showsInbox
        let name = inbox ? String(localized: "Boîte de réception") : title
        // The colour says the mailbox of a folder: said in words to who does not see it.
        let failing = account?.hasError == true
        let spoken = [name, account?.name, failing ? String(localized: "Erreur de connexion") : nil]
            .compactMap(\.self).joined(separator: ", ")
        return HStack(spacing: 7) {
            if let account {
                Circle().fill(Color(accountHex: account.color) ?? Color.info).frame(width: 9, height: 9)
            }
            Text(name)
                .plimailFont(13, weight: account == nil ? .medium : .semibold)
                .foregroundStyle(account == nil ? Color.ink2 : Color.ink)
                .layoutPriority(1)
            if inbox, let account {
                Text(account.name).plimailFont(13).foregroundStyle(Color.ink2)
            }
            // What the mailbox's chip says with a dot.
            if failing {
                Image(systemName: "exclamationmark.triangle.fill").plimailFont(11).foregroundStyle(Color.warning)
            }
        }
        .lineLimit(1)
        .padding(.horizontal, 20)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isStaticText)
        .accessibilityLabel(spoken)
        .accessibilityIdentifier("listTitle")
    }

    /// The inbox of one mailbox, by the mailbox itself or by its folder.
    private var showsInbox: Bool {
        switch scope {
        case .account: true
        case .mailbox(let mailbox): mailbox.role == .inbox
        case .all, .label, .promotions: false
        }
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                FilterChip(title: String(localized: "Toutes"), selected: scope == .all) { scope = .all }
                    .accessibilityIdentifier("chip-all")
                ForEach(store.accounts) { account in
                    FilterChip(title: account.name, selected: scope == .account(account.id), alert: account.hasError) {
                        scope = .account(account.id)
                    }
                    .accessibilityIdentifier("chip-\(account.initials)")
                }
            }
        }
        .contentMargins(.horizontal, 16, for: .scrollContent)
    }

    private var list: some View {
        let shown = entries
        return List {
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, entry in
                entryView(entry, index: index)
                    .onAppear { LaunchTrace.shown("list") }
            }
            if results == nil, feed.hasMore {
                // Reads the next pages while it is on screen: each page added runs the task again.
                ProgressView()
                    .tint(Color.ink2)
                    .frame(maxWidth: .infinity, minHeight: 56)
                    .listRowStyle()
                    .accessibilityIdentifier("loadingMore")
                    .task(id: feed.pages) { await loadMore() }
            }
            // Room for the bar and "Nouveau message" over the last row.
            // The last mail stops above « Nouveau message », whether the header is folded or not: its swipe buttons stay in reach.
            Color.clear.frame(height: 220).listRowStyle()
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
        .environment(\.defaultMinListRowHeight, 0)
        .reportsScroll()
        // Not cancelled by the list drawing again as the answer arrives: a cancelled refresh leaves the pull's
        // gap at the top of the list.
        .refreshable { await Task { await sync() }.value }
        .overlay { placeholder }
    }

    // MARK: Search

    private var searchScreen: some View {
        VStack(alignment: .leading, spacing: 0) {
            SearchCapsule(
                prompt: String(localized: "Rechercher dans les mails"), text: $query, active: true,
                focus: $searchFocused, onMenu: {}, onOpen: {}, onBack: { closeSearch() },
                onSubmit: { rememberSearch() })
            searchChips.padding(.top, 4)
            let shown = displayed
            let typed = query.trimmingCharacters(in: .whitespaces).count >= 2
            List {
                if !recents.isEmpty {
                    SectionLabel(text: String(localized: "Récents"), top: 4, weight: .medium).listRowStyle()
                    ForEach(recents.prefix(4), id: \.self) { recent in
                        Button { query = recent } label: {
                            HStack(spacing: 12) {
                                Image(systemName: "clock").plimailFont(16).foregroundStyle(Color.ink2).frame(width: 18)
                                Text(recent).plimailFont(15).foregroundStyle(Color.ink)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 16)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .listRowStyle()
                    }
                }
                if typed {
                    SectionLabel(text: String(localized: "Résultats"), top: 12, weight: .medium).listRowStyle()
                    ForEach(Array(shown.enumerated()), id: \.element.id) { index, message in
                        row(message, index: index, showsPreview: true)
                    }
                    if shown.isEmpty {
                        Text("Aucun résultat.").plimailFont(15).foregroundStyle(Color.ink2)
                            .padding(.horizontal, 16).padding(.vertical, 8).listRowStyle()
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.immediately)
            .environment(\.defaultMinListRowHeight, 0)
        }
        .background(Color.canvas.ignoresSafeArea())
        // It appears again each time a mail opened from the results is closed.
        .onAppear {
            if wantsSearchKeyboard { searchFocused = true }
            wantsSearchKeyboard = false
        }
    }

    private var searchChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                placeMenu
                FilterChip(title: String(localized: "Toutes"), selected: searchFilter == .all) { searchFilter = .all }
                FilterChip(title: String(localized: "Non lus"), selected: searchFilter == .unread) { searchFilter = .unread }
                FilterChip(title: String(localized: "Pièces jointes"), selected: searchFilter == .attachments) {
                    searchFilter = .attachments
                }
            }
        }
        .contentMargins(.horizontal, 16, for: .scrollContent)
    }

    /// "Dans : …": every mailbox, one mailbox (every folder of it), or the folder open. The list on screen decides the
    /// default: its account, or every mailbox from the unified list.
    private var placeMenu: some View {
        let place = effectivePlace
        let title: String =
            switch place {
            case .folder(_, let path):
                if case .mailbox(let mailbox) = scope, mailbox.path == path { mailbox.title } else { path }
            case .account(let id): store.account(id)?.name ?? String(localized: "Boîte mail")
            case .everywhere: String(localized: "Toutes les boîtes")
            }
        return ThemedMenu(sections: {
            var boxes = [
                MenuAction(
                    title: String(localized: "Toutes les boîtes"), symbol: "tray.2", checked: place == .everywhere,
                    identifier: "searchPlace-all"
                ) { searchPlace = .everywhere }
            ]
            for account in store.accounts {
                boxes.append(
                    MenuAction(
                        title: account.name, subtitle: account.name == account.email ? nil : account.email,
                        dot: Color(accountHex: account.color) ?? Color.info, checked: place == .account(account.id),
                        identifier: "searchPlace-\(account.email)"
                    ) { searchPlace = .account(account.id) })
            }
            var sections = [MenuSection(boxes)]
            if case .mailbox(let mailbox) = scope {
                let folder = SearchPlace.folder(accountId: mailbox.accountId, path: mailbox.path)
                sections.append(
                    MenuSection([
                        MenuAction(
                            title: String(localized: "Ce dossier : \(mailbox.title)"), symbol: "folder",
                            checked: place == folder, identifier: "searchPlace-folder"
                        ) { searchPlace = folder }
                    ]))
            }
            return sections
        }) {
            HStack(spacing: 4) {
                Text("Dans : \(title)").lineLimit(1)
                Image(systemName: "chevron.down").plimailFont(10, weight: .semibold)
            }
            .plimailFont(13, weight: .semibold)
            .padding(.horizontal, 12)
            .frame(minHeight: 32)
            .foregroundStyle(Color.ink)
            .overlay(Capsule().stroke(Color.lineStrong, lineWidth: 1))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(String(localized: "Rechercher dans : \(title)"))
        .accessibilityIdentifier("searchPlaceMenu")
    }

    private func closeSearch() {
        searchFocused = false
        searching = false
        query = ""
        searchFilter = .all
        searchPlace = nil
    }

    /// The words searched for, newest first, kept on this phone.
    private func rememberSearch() {
        let text = query.trimmingCharacters(in: .whitespaces)
        guard text.count >= 2 else { return }
        recents = Array(([text] + recents.filter { $0.caseInsensitiveCompare(text) != .orderedSame }).prefix(8))
        UserDefaults.standard.set(recents, forKey: AccountTraces.recentSearches)
    }

    private func matchesFilter(_ message: MessageSummary) -> Bool {
        switch searchFilter {
        case .all: true
        case .unread: !message.isRead
        case .attachments: message.hasAttachments
        }
    }

    private func row(_ message: MessageSummary, index: Int, showsPreview: Bool) -> some View {
        let chosen = selection?.contains(message.id) == true
        var inSentBox = false
        var inDrafts = false
        if case .mailbox(let mailbox) = scope {
            inDrafts = mailbox.role == .drafts
            inSentBox = mailbox.role == .sent || inDrafts
        }
        let recipients = message.listRecipients(ownAddresses: store.ownAddresses, inSentBox: inSentBox)
        let name = message.listName(ownAddresses: store.ownAddresses, inSentBox: inSentBox)
        let namesRecipients = recipients != nil || inSentBox
        return actionable(message) {
            MessageRow(
                message: message, index: index, showsPreview: showsPreview, name: name, recipients: recipients,
                chosen: chosen, client: store.client, labels: store.labels(of: message.labels), inDrafts: inDrafts,
                onAvatarTap: { if selection == nil { selection = [message.id] } else { toggle(message.id) } }
            )
        }
    }

    /// A mail of a frame: compact, with the gestures of a row of its own. The user's own reply is « Moi · Envoyé »,
    /// shown for context: it opens and nothing else.
    private func memberRow(_ message: MessageSummary, part: FramePart) -> some View {
        let chosen = selection?.contains(message.id) == true
        let name = message.isContext ? String(localized: "Moi") : message.listName(ownAddresses: store.ownAddresses)
        return actionable(message) {
            ConversationMemberRow(
                message: message, name: name, part: part, chosen: chosen, client: store.client,
                labels: store.labels(of: message.labels),
                onAvatarTap: { if selection == nil { selection = [message.id] } else { toggle(message.id) } }
            )
            .inFrame(part)
        }
    }

    /// What every row of the list does on a touch, for that mail only, by its id: open, select, mark, archive, delete.
    /// A sent reply shown as context only opens.
    private func actionable<Content: View>(_ message: MessageSummary, @ViewBuilder _ content: () -> Content) -> some View {
        let chosen = selection?.contains(message.id) == true
        let context = message.isContext
        return content()
            .contentShape(Rectangle())
            .accessibilityAddTraits(chosen ? .isSelected : [])
            .overlay(alignment: .trailing) {
                if opening == message.id { ProgressView().padding(.trailing, 16) }
            }
            .onTapGesture {
                if selection != nil { if !context { toggle(message.id) } } else { open(message) }
            }
            .onLongPressGesture { if selection == nil, !context { selection = [message.id] } }
            .accessibilityAction(named: Text("Ouvrir")) { open(message) }
            .accessibilityActions {
                if !context {
                    Button(message.isRead ? String(localized: "Marquer non lu") : String(localized: "Marquer lu")) {
                        setRead(message.id, !message.isRead, sendToServer: true, offerUndo: true)
                    }
                    Button(message.isStarred ? String(localized: "Retirer l'étoile") : String(localized: "Étoile")) { toggleStar(message) }
                    Button("Archiver") { remove(message, .archive) }
                    Button("Corbeille") { remove(message, .trash) }
                    Button("Sélectionner") { selection = [message.id] }
                }
            }
            .listRowStyle()
            .swipeActions(edge: .leading, allowsFullSwipe: selection == nil) {
                if selection == nil, !context { Button {
                    setRead(message.id, !message.isRead, sendToServer: true, offerUndo: true)
                } label: {
                    Label(message.isRead ? String(localized: "Marquer non lu") : String(localized: "Marquer lu"), systemImage: message.isRead ? "envelope.badge" : "envelope.open")
                }
                .tint(Color.info) }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: selection == nil) {
                if selection == nil, !context {
                // The first button is the one a full swipe runs.
                Button(role: .destructive) { remove(message, .trash) } label: {
                    Label("Corbeille", systemImage: "trash")
                }
                .tint(Color.warning)
                Button { remove(message, .archive) } label: {
                    Label("Archiver", systemImage: "archivebox")
                }
                .tint(Color.connector)
                Button { remove(message, inJunk ? .notSpam : .spam) } label: {
                    Label(inJunk ? String(localized: "Pas indésirable") : String(localized: "Indésirable"), systemImage: inJunk ? "tray.and.arrow.down" : "xmark.bin")
                }
                .tint(Color.ink3)
                }
            }
    }

    /// What the main list draws: frames for the conversations when they are kept together, else the rows as they are.
    /// The search's answer is always flat.
    private var entries: [ListEntry] {
        if results != nil { return displayed.map { .mail($0) } }
        let open = Set(path.map(\.id))
        return ConversationLayout.build(feed.visible, expanded: expanded, keeping: drawn.union(open))
    }

    /// The ids of the mails the list shows now.
    private var shownIds: [String] { entries.compactMap { $0.message?.id } }

    @ViewBuilder private func entryView(_ entry: ListEntry, index: Int) -> some View {
        switch entry {
        case .mail(let message):
            row(message, index: index, showsPreview: true)
        case .head(let frame):
            let mails = Set(frame.mailIds)
            let all = selection.map { !mails.isEmpty && mails.isSubset(of: $0) } ?? false
            ConversationHeader(
                frame: frame, allChosen: all, selecting: selection != nil,
                onTap: { if selection != nil { toggleFrame(frame) } },
                menu: { frameMenu(frame) }
            )
            .inFrame(.head)
            .listRowStyle()
        case .member(let message, _, let last):
            memberRow(message, part: last ? .last : .middle)
        case .more(let key, let hidden):
            ConversationMoreRow(hidden: hidden) { withAnimation(.easeOut(duration: 0.15)) { _ = expanded.insert(key) } }
                .inFrame(.last, divider: false)
                .listRowStyle()
        }
    }

    /// A tap on the header while selecting: every mail of the folder in the conversation, or none.
    private func toggleFrame(_ frame: ConversationFrame) {
        guard var chosen = selection, !frame.partial else { return }
        let mails = Set(frame.mailIds)
        if mails.isSubset(of: chosen) { chosen.subtract(mails) } else { chosen.formUnion(mails) }
        selection = chosen
    }

    /// The header's menu: what is done to the conversation as a whole, from this folder's mails only (the hidden ones
    /// included, the sent replies shown as context never). Not offered when the list holds only part of it.
    private func frameMenu(_ frame: ConversationFrame) -> [MenuSection] {
        let mails = ConversationLayout.mails(of: frame.id, in: feed.messages)
        guard !frame.partial else {
            return [
                MenuSection([
                    MenuAction(
                        title: String(localized: "Conversation trop longue pour une action groupée"), enabled: false,
                        identifier: "conversationTooLong") {}
                ])
            ]
        }
        let unread = mails.contains { !$0.isRead }
        return [
            MenuSection([
                MenuAction(
                    title: String(localized: "Sélectionner les \(mails.count) mails"), symbol: "checkmark.circle",
                    identifier: "conversationSelect"
                ) { selection = Set(mails.map(\.id)) },
                MenuAction(
                    title: unread ? String(localized: "Marquer comme lus") : String(localized: "Marquer comme non lus"),
                    symbol: unread ? "envelope.open" : "envelope.badge", identifier: "conversationRead"
                ) { mark(mails, read: unread) },
            ]),
            MenuSection([
                MenuAction(
                    title: String(localized: "Archiver les \(mails.count) mails"), symbol: "archivebox",
                    identifier: "conversationArchive"
                ) { removeRows(mails, .archive) },
                MenuAction(
                    title: String(localized: "Mettre les \(mails.count) mails à la corbeille"), symbol: "trash",
                    role: .destructive, identifier: "conversationTrash"
                ) { removeRows(mails, .trash) },
            ]),
        ]
    }

    /// The list is a Junk folder: its mail can be put back with « Pas indésirable ».
    private var inJunk: Bool {
        if case .mailbox(let mailbox) = scope { return mailbox.role == .junk }
        return false
    }

    // MARK: Selection

    /// The folders « Tout marquer comme lu » reaches: what the list shows, one per account. Empty for a label,
    /// which spans folders the server cannot mark in one call.
    private var markAllTargets: [(accountId: String, path: String)] {
        switch scope {
        case .all: store.accounts.map { ($0.id, "INBOX") }
        case .account(let id): [(id, "INBOX")]
        case .mailbox(let mailbox): [(mailbox.accountId, mailbox.path)]
        case .label: []
        }
    }

    /// The whole folder, not only the loaded rows: the loaded ones turn read at once, and come back if no call took.
    private func markAllRead() {
        guard store.requireOnline() else { return }
        let targets = markAllTargets
        let unread = messages.filter { !$0.isRead }.map(\.id)
        selection = nil
        for id in unread { update(id) { $0.isRead = true } }
        guard store.sample == nil else { return }
        let store = self.store
        let model = self.model
        Task {
            var failure: (any Error)?
            var done = 0
            for target in targets {
                do {
                    try await store.client.markAllRead(accountId: target.accountId, folder: target.path)
                    done += 1
                } catch { failure = error }
            }
            if done == 0 { for id in unread { update(id) { $0.isRead = false } } }
            if let failure, let text = model.failure(failure) { store.show(text, isError: true) }
            store.mailChanged()
            await PushCenter.shared.refreshBadge(client: store.client)
        }
    }

    private var selectedMessages: [MessageSummary] {
        let chosen = selection ?? []
        // A sent reply shown as context never joins an action, whatever put its id in the selection.
        return ConversationLayout.selectable(displayed).filter { chosen.contains($0.id) }
    }

    /// The mailbox the selection sits in, hidden from the move list; nil when the list spans several.
    private var currentPath: String {
        if case .mailbox(let mailbox) = scope { return mailbox.path }
        return "INBOX"
    }

    private func toggle(_ id: String) {
        guard var chosen = selection else { return }
        if chosen.contains(id) { chosen.remove(id) } else { chosen.insert(id) }
        selection = chosen
    }

    private func selectionBar(_ chosen: Set<String>) -> some View {
        let messages = selectedMessages
        let none = chosen.isEmpty
        let oneAccount = Set(messages.map(\.accountId)).count == 1
        let allRead = messages.allSatisfy(\.isRead)
        return HStack(spacing: 0) {
            SelectionButton(
                symbol: allRead ? "envelope.badge" : "envelope.open",
                title: allRead ? String(localized: "Marquer comme non lu") : String(localized: "Marquer comme lu"), id: "selectionRead"
            ) { markSelection(read: !allRead) }
            SelectionButton(symbol: "archivebox", title: String(localized: "Archiver"), id: "selectionArchive") {
                removeSelection(.archive)
            }
            SelectionButton(symbol: "folder", title: String(localized: "Déplacer"), id: "selectionMove") {
                if store.requireOnline() { movingSelection = true }
            }
            .disabled(!oneAccount)
            SelectionButton(symbol: "trash", title: String(localized: "Corbeille"), id: "selectionTrash") {
                removeSelection(.trash)
            }
            ThemedMenu(actions: {
                let allStarred = messages.allSatisfy(\.isStarred)
                return [
                    MenuAction(
                        title: allStarred ? String(localized: "Retirer l'étoile") : String(localized: "Étoile"),
                        symbol: allStarred ? "star.slash" : "star", identifier: "selectionStar"
                    ) { starSelection(!allStarred) },
                    MenuAction(
                        title: inJunk ? String(localized: "Pas indésirable") : String(localized: "Indésirable"),
                        symbol: inJunk ? "tray.and.arrow.down" : "xmark.bin", identifier: "selectionJunk"
                    ) { removeSelection(inJunk ? .notSpam : .spam) },
                    MenuAction(title: String(localized: "Étiquettes…"), symbol: "tag", identifier: "selectionLabels") {
                        labellingSelection = true
                    },
                ]
            }) {
                SelectionLabel(symbol: "ellipsis", title: String(localized: "Plus"))
            }
            .accessibilityIdentifier("selectionMore")
        }
        .disabled(none)
        .opacity(none ? 0.4 : 1)
        .background(Color.canvas.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { RowDivider() }
    }

    private func starSelection(_ starred: Bool) {
        guard store.requireOnline() else { return }
        let chosen = selectedMessages.filter { $0.isStarred != starred }
        let store = self.store
        let model = self.model
        selection = nil
        for message in chosen {
            let id = message.id
            update(id) { $0.isStarred = starred }
            guard store.sample == nil else { continue }
            Task {
                do {
                    try await store.client.setStarred(messageId: id, starred)
                } catch {
                    update(id) { $0.isStarred = !starred }
                    if let text = model.failure(error) { store.show(text, isError: true) }
                }
            }
        }
    }

    /// Puts and takes labels on `targets`: the rows follow at once, and those the server did not label get theirs back.
    private func applyLabels(_ targets: [MessageSummary], add: [String], remove: [String]) {
        guard store.requireOnline(), !targets.isEmpty else { return }
        let ids = targets.map(\.id)
        let before = Dictionary(targets.map { ($0.id, $0.labels) }, uniquingKeysWith: { first, _ in first })
        selection = nil
        for id in ids { update(id) { $0.labels = LabelEdit.apply($0.labels, add: add, remove: remove) } }
        guard store.sample == nil else { return }
        let store = self.store
        let model = self.model
        Task {
            do {
                let failed = try await store.client.applyLabels(messageIds: ids, add: add, remove: remove)
                for id in failed { update(id) { $0.labels = before[id] ?? nil } }
                if !failed.isEmpty {
                    store.show(String(localized: "Certains messages n'ont pas pu être étiquetés."), isError: true)
                }
                // In a label's list, a message that lost the label leaves it.
                if case .label(let shown) = scope, remove.contains(shown.id) {
                    for id in ids where !failed.contains(id) { drop(id) }
                }
            } catch {
                for id in ids { update(id) { $0.labels = before[id] ?? nil } }
                if let text = model.failure(error) { store.show(text, isError: true) }
            }
        }
    }

    /// The rows turn at once; those the server did not update, or all of them on an error, turn back.
    private func markSelection(read: Bool) { mark(selectedMessages, read: read) }

    private func mark(_ targets: [MessageSummary], read: Bool) {
        guard store.requireOnline() else { return }
        let ids = targets.filter { $0.isRead != read }.map(\.id)
        selection = nil
        guard !ids.isEmpty else { return }
        for id in ids { update(id) { $0.isRead = read } }
        guard store.sample == nil else { return }
        let store = self.store
        let model = self.model
        Task {
            do {
                let done = Set(try await store.client.setRead(messageIds: ids, read))
                for id in ids where !done.contains(id) { update(id) { $0.isRead = !read } }
                if done.count < ids.count {
                    store.show(String(localized: "Certains messages n'ont pas pu être mis à jour."), isError: true)
                }
                await PushCenter.shared.refreshBadge(client: store.client)
            } catch {
                for id in ids { update(id) { $0.isRead = !read } }
                if let text = model.failure(error) { store.show(text, isError: true) }
            }
        }
    }

    /// One toast for the whole selection: "Annuler" puts every message back, a failure puts back those the
    /// server did not take.
    private func removeSelection(_ removal: Removal) { removeRows(selectedMessages, removal) }

    /// The same for a conversation's header: its folder's mails by their ids.
    private func removeRows(_ rows: [MessageSummary], _ removal: Removal) {
        guard store.requireOnline() else { return }
        let chosen = rows
        selection = nil
        guard !chosen.isEmpty else { return }
        let ids = Set(chosen.map(\.id))
        let rows = chosen
        let before = messages
        let resultsBefore = results
        for id in ids { drop(id) }
        store.hold(ids)
        let permanent = removal == .trash && scope.deletesPermanently
        let count = chosen.count
        let text: String =
            switch removal {
            case .archive: String(localized: "\(count) messages archivés")
            case .trash:
                permanent
                    ? String(localized: "\(count) messages supprimés définitivement")
                    : String(localized: "\(count) messages placés dans la corbeille")
            case .move(let mailbox): String(localized: "\(count) messages déplacés vers \(mailbox.title)")
            case .snooze: String(localized: "\(count) messages mis de côté")
            case .wake: String(localized: "\(count) messages remis dans la boîte")
            case .spam: String(localized: "\(count) messages déplacés dans Indésirables")
            case .notSpam: String(localized: "\(count) messages remis dans la boîte")
            }
        let store = self.store
        let model = self.model
        let list = $feed
        let found = $results
        // Puts back the messages `failed` names, in the order they had.
        let putBack: @MainActor (Set<String>) -> Void = { failed in
            list.wrappedValue.messages = ConversationLayout.restoring(
                failed, from: before, into: list.wrappedValue.messages)
            if found.wrappedValue != nil, let resultsBefore {
                let shown = Set(found.wrappedValue!.map(\.id)).union(failed)
                found.wrappedValue = resultsBefore.filter { shown.contains($0.id) }
            }
        }
        store.show(
            text,
            undo: {
                store.release(ids)
                putBack(ids)
            },
            commit: {
                defer {
                    store.release(ids)
                    store.mailChanged()
                }
                guard store.sample == nil else { return }
                do {
                    switch removal {
                    case .archive:
                        let done = Set(try await store.client.archive(messageIds: rows.map(\.id)))
                        if done != ids {
                            putBack(ids.subtracting(done))
                            store.show(String(localized: "Certains messages n'ont pas pu être archivés."), isError: true)
                        }
                    case .trash:
                        var failed = Set<String>()
                        var lastError: (any Error)?
                        // Each mail by its id: one that was behind « Voir les N autres » goes too, a sent reply never.
                        for id in ids {
                            do { try await store.client.delete(messageId: id) } catch {
                                failed.insert(id)
                                lastError = error
                            }
                        }
                        if !failed.isEmpty {
                            putBack(failed)
                            if let lastError, let text = model.failure(lastError) { store.show(text, isError: true) }
                        }
                    case .move(let mailbox):
                        let moved = Set(try await store.client.move(rows: rows, to: mailbox))
                        if moved != ids {
                            putBack(ids.subtracting(moved))
                            store.show(String(localized: "Certains messages n'ont pas été déplacés."), isError: true)
                        }
                    case .spam, .notSpam:
                        var failed = Set<String>()
                        var lastError: (any Error)?
                        for id in ids {
                            do {
                                if removal == .spam {
                                    try await store.client.markSpam(messageId: id)
                                } else {
                                    try await store.client.markNotSpam(messageId: id)
                                }
                            } catch {
                                failed.insert(id)
                                lastError = error
                            }
                        }
                        if !failed.isEmpty {
                            putBack(failed)
                            if let lastError, let text = model.failure(lastError) { store.show(text, isError: true) }
                        }
                    case .snooze, .wake:
                        var failed = Set<String>()
                        var lastError: (any Error)?
                        for id in ids {
                            do {
                                if case .snooze(let date) = removal {
                                    try await store.client.snooze(messageId: id, until: date)
                                } else {
                                    try await store.client.unsnooze(messageId: id)
                                }
                            } catch {
                                failed.insert(id)
                                lastError = error
                            }
                        }
                        if !failed.isEmpty {
                            putBack(failed)
                            if let lastError, let text = model.failure(lastError) { store.show(text, isError: true) }
                        }
                    }
                } catch {
                    putBack(ids)
                    if let text = model.failure(error) { store.show(text, isError: true) }
                }
            })
    }

    @ViewBuilder private var placeholder: some View {
        if !loaded {
            ProgressView().tint(Color.ink2)
        } else if displayed.isEmpty, results != nil || !feed.hasMore {
            if failed {
                EmptyState(
                    text: String(localized: "Impossible de charger les messages."), symbol: "exclamationmark.triangle"
                ) {
                    loaded = false
                    store.mailChanged()
                }
            } else if query.isEmpty {
                EmptyState(text: String(localized: "Aucun message."), symbol: "tray")
            } else {
                EmptyState(text: String(localized: "Aucun résultat."), symbol: "magnifyingglass")
            }
        }
    }

    private var title: String {
        switch scope {
        case .all: String(localized: "Toutes les boîtes")
        case .account(let id): store.account(id)?.name ?? ""
        case .mailbox(let mailbox): mailbox.title
        case .label(let label): label.name
        }
    }

    /// The rows: the search results, else the loaded pages down to where every mailbox has been read.
    private var displayed: [MessageSummary] {
        guard let results else { return feed.visible }
        return searching ? results.filter(matchesFilter) : results
    }

    /// The loaded messages that hold every word of the query: shown while the server searches.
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
        defer { if !Task.isCancelled { readsOnReturn = true } }
        if let sample = store.sample {
            var next = MessageFeed(sources: [])
            next.messages = sample.messages
            feed = next
            loaded = true
            return
        }
        // What this phone kept of the list, at once: offline it is all there is, online the server's answer replaces it.
        await store.restoreAccounts()
        if await applyStartScope() { return }
        let kept = sources
        if feed.sources != kept, let cached = await store.keptFeed(kept), !Task.isCancelled {
            var shown = cached
            if !together { shown.messages = shown.messages.map(\.standalone) }
            feed = shown
            loaded = true
        }
        do {
            try await store.loadAccounts()
            if await applyStartScope() { return }
            let sources = self.sources
            let client = store.client
            let size = Self.pageSize
            let together = self.together
            var next = MessageFeed(sources: sources)
            try await withThrowingTaskGroup(of: (MessageFeed.Source, MessagePage).self) { group in
                for source in sources {
                    group.addTask {
                        (source, try await client.messagePage(
                            accountId: source.accountId, mailboxPath: source.path, limit: size, conversations: together))
                    }
                }
                for try await (source, page) in group { next.add(page, from: source) }
            }
            feed = next
            // What the user just removed waits for its toast: a list read again must not bring it back.
            if !store.pendingRemovals.isEmpty { feed.messages.removeAll { store.pendingRemovals.contains($0.id) } }
            failed = false
        } catch is CancellationError {
            return
        } catch {
            guard model.failure(error) != nil else { return }
            // Nothing kept for this list: not the previous list's messages under this one's title.
            if feed.sources != sources { feed = MessageFeed(sources: sources) }
            failed = true
        }
        loaded = true
    }

    /// The first time, once there are accounts: the view the user left, or the first account's inbox when
    /// nothing was saved (as Mail does). True when the scope changed: the list is then loaded again for it.
    private func applyStartScope() async -> Bool {
        guard !startApplied, !store.accounts.isEmpty else { return false }
        startApplied = true
        let start = await StartScope.restore(accounts: store.accounts) { id in try? await store.mailboxes(accountId: id) }
        guard start != scope else { return false }
        scope = start
        return true
    }

    /// Réglages › « Garder les conversations ensemble » (on unless the account says otherwise): the list asks the
    /// server for whole conversations and draws a frame for each. Not in search, the drafts, the trash, the snoozed
    /// mail and a label's list, which stay flat.
    private var together: Bool { store.preferences.keepConversationsTogether && scope.keepsConversations }

    /// The mailboxes the list reads.
    private var sources: [MessageFeed.Source] {
        switch scope {
        case .all: store.accounts.map { MessageFeed.Source(accountId: $0.id, path: "INBOX") }
        case .account(let id): [MessageFeed.Source(accountId: id, path: "INBOX")]
        case .mailbox(let mailbox): [MessageFeed.Source(accountId: mailbox.accountId, path: mailbox.path)]
        case .label(let label): [MessageFeed.Source.label(label.id)]
        }
    }

    /// The next page of each mailbox the list waits for.
    private func loadMore() async {
        let store = self.store
        let model = self.model
        let wanted = feed.sourcesToLoad.compactMap { source in feed.cursor(for: source).map { (source, $0) } }
        guard !wanted.isEmpty, store.sample == nil else { return }
        let client = store.client
        let size = Self.pageSize
        let together = self.together
        let pending = store.pendingRemovals
        do {
            try await withThrowingTaskGroup(of: (MessageFeed.Source, String, MessagePage).self) { group in
                for (source, cursor) in wanted {
                    group.addTask {
                        (source, cursor, try await client.messagePage(
                            accountId: source.accountId, mailboxPath: source.path, limit: size, cursor: cursor,
                            conversations: together))
                    }
                }
                for try await (source, cursor, page) in group {
                    // A list read again meanwhile (another scope, a sync) has its own cursors: this page is not its.
                    guard feed.cursor(for: source) == cursor else { continue }
                    feed.add(page, from: source, excluding: pending.union(store.pendingRemovals))
                }
            }
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }

    /// Asks the server once typing pauses; the loaded list answers meanwhile, and alone when the server cannot.
    private func search() async {
        let store = self.store
        let model = self.model
        let text = query.trimmingCharacters(in: .whitespaces)
        guard text.count >= 2 else {
            results = nil
            return
        }
        let place = effectivePlace
        results = filtered.filter { place.accountId == nil || $0.accountId == place.accountId }
        guard store.sample == nil else { return }
        do {
            try await Task.sleep(for: .milliseconds(350))
            let found = try await store.client.search(text, in: place)
            results = found
            await store.learnFolders(of: found.map(\.accountId))
        } catch is CancellationError {
            return
        } catch PlimailError.rejected(let reason, _) where reason == "tooManyRequests" {
            store.show(String(localized: "Trop de recherches. Réessayez dans un instant."), isError: true)
        } catch let error as URLError where error.code == .cancelled {
            return
        } catch where PlimailClient.isNoServer(error) || store.isOffline {
            // No server: sender, subject and text of the mail kept on the phone.
            guard let cache = store.cache else { return }
            results = await cache.searchKept(text, accountId: place.accountId, folder: place.mailboxPath)
            store.show(String(localized: "Hors ligne : résultats du courrier gardé sur le téléphone."), isError: false)
        } catch {
            if model.failure(error) != nil {
                store.show(String(localized: "Recherche impossible sur le serveur : résultats du courrier chargé."), isError: true)
            }
        }
    }

    /// A draft opens in the composer, where it is saved again in place; any other message in the reader.
    private func open(_ message: MessageSummary) {
        if searching { rememberSearch() }
        guard case .mailbox(let mailbox) = scope, mailbox.role == .drafts, store.sample == nil else {
            path.append(message)
            return
        }
        let store = self.store
        let model = self.model
        opening = message.id
        Task {
            defer { opening = nil }
            do {
                async let detail = store.client.message(id: message.id)
                async let body = store.client.body(messageId: message.id)
                let (loadedDetail, loadedBody) = try await (detail, body)
                switch Draft.opening(loadedDetail, body: loadedBody) {
                case .compose(let draft): store.write(draft)
                case .encrypted: store.show(MailWarning.encryptedDraft.text)
                case .read: path.append(message)
                }
            } catch {
                if let text = model.failure(error) { store.show(text, isError: true) }
            }
        }
    }

    /// A tapped notification: its message in the reader, over whatever was open. Read from the server, as it
    /// may not be loaded yet (or ever, in this scope).
    private func openPushed() async {
        guard let link = PushCenter.shared.opening, store.sample == nil else { return }
        let store = self.store
        let model = self.model
        do {
            let detail = try await store.client.message(id: link.messageId)
            path = [
                MessageSummary(
                    id: detail.id, accountId: detail.accountId, subject: detail.subject, fromName: detail.from?.name,
                    fromEmail: detail.from?.email, date: detail.date, snippet: nil, isRead: detail.isRead,
                    isStarred: detail.isStarred, replyMarks: detail.replyMarks, senderVerified: detail.senderVerified,
                    folder: detail.folder)
            ]
        } catch is CancellationError {
            return
        } catch {
            if let text = model.failure(error) { store.show(text, isError: true) }
        }
        // Last: it changes this task's id, which would cancel the read above.
        if PushCenter.shared.opening == link { PushCenter.shared.opening = nil }
    }

    /// Asks the server to sync, then reads the list again.
    private func sync() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else { return }
        do {
            switch scope {
            case .all, .label: try await store.client.syncNow()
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
        if let index = messages.firstIndex(where: { $0.id == id }) { change(&messages[index]) }
        if let index = results?.firstIndex(where: { $0.id == id }) { change(&results![index]) }
    }

    private func toggleStar(_ message: MessageSummary) {
        guard store.requireOnline() else { return }
        let id = message.id
        let starred = !message.isStarred
        let store = self.store
        let model = self.model
        update(id) { $0.isStarred = starred }
        guard store.sample == nil else { return }
        Task {
            do {
                try await store.client.setStarred(messageId: id, starred)
            } catch {
                update(id) { $0.isStarred = !starred }
                if let text = model.failure(error) { store.show(text, isError: true) }
            }
        }
    }

    private func drop(_ id: String) {
        messages.removeAll { $0.id == id }
        results?.removeAll { $0.id == id }
    }

    private func setRead(_ id: String, _ read: Bool, sendToServer: Bool = false, offerUndo: Bool = false) {
        if sendToServer, !store.requireOnline() { return }
        let store = self.store
        let model = self.model
        update(id) { $0.isRead = read }
        if offerUndo {
            store.show(
                read ? String(localized: "Marqué comme lu") : String(localized: "Marqué comme non lu"),
                undo: { setRead(id, !read, sendToServer: sendToServer) })
        }
        guard sendToServer, store.sample == nil else { return }
        Task {
            do {
                try await store.client.setRead(messageId: id, read)
                await PushCenter.shared.refreshBadge(client: store.client)
            } catch {
                update(id) { $0.isRead = !read }
                if let message = model.failure(error) { store.show(message, isError: true) }
            }
        }
    }

    /// Takes the message out of the list at once; the server gets the archive or delete when the toast goes.
    private func remove(_ original: MessageSummary, _ removal: Removal) {
        guard store.requireOnline() else { return }
        // Always this mail and nothing else, by its id, whatever conversation its row stands in.
        let message = original
        let before = messages
        let resultsBefore = results
        // Not in the list (opened from a notification, or a mail of the conversation): the action still goes out.
        drop(message.id)
        store.hold([message.id])
        let permanent = removal == .trash && scope.deletesPermanently
        let text: String =
            switch removal {
            case .archive: String(localized: "Message archivé")
            case .trash:
                permanent
                    ? String(localized: "Message supprimé définitivement")
                    : String(localized: "Message placé dans la corbeille")
            case .move(let mailbox): String(localized: "Déplacé vers \(mailbox.title)")
            case .snooze: String(localized: "Message mis de côté")
            case .wake: String(localized: "Message remis dans la boîte")
            case .spam: String(localized: "Message déplacé dans Indésirables")
            case .notSpam: String(localized: "Message remis dans la boîte")
            }
        // The commit runs after the toast, maybe once this view is gone: it holds the store and the model, not
        // the environment. A failure puts the message back in the list.
        let store = self.store
        let model = self.model
        let list = $feed
        let found = $results
        // Once only: the list may have been read again meanwhile, with the message still on the server.
        let putBack: @MainActor () -> Void = {
            list.wrappedValue.messages = ConversationLayout.restoring(
                [message.id], from: before, into: list.wrappedValue.messages)
            if let resultsBefore, let shown = found.wrappedValue, !shown.contains(where: { $0.id == message.id }) {
                found.wrappedValue = ConversationLayout.restoring([message.id], from: resultsBefore, into: shown)
            }
        }
        let held = [message.id]
        store.show(
            text,
            undo: {
                store.release(held)
                putBack()
            },
            commit: {
                // Once the server has answered, the lists read again: what they show is what it holds.
                defer {
                    store.release(held)
                    store.mailChanged()
                }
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
                    case .move(let mailbox):
                        let moved = try await store.client.move(rows: [message], to: mailbox)
                        if !moved.contains(message.id) {
                            putBack()
                            store.show(String(localized: "Le message n'a pas été déplacé."), isError: true)
                        }
                    case .snooze(let date):
                        try await store.client.snooze(messageId: message.id, until: date)
                    case .wake:
                        try await store.client.unsnooze(messageId: message.id)
                    case .spam:
                        try await store.client.markSpam(messageId: message.id)
                    case .notSpam:
                        try await store.client.markNotSpam(messageId: message.id)
                    }
                } catch PlimailError.rejected("badRequest", let reason?) where reason.contains("Message-ID") {
                    putBack()
                    store.show(
                        String(localized: "Ce message n'a pas d'identifiant (Message-ID) : il ne peut pas être mis de côté."),
                        isError: true)
                } catch {
                    putBack()
                    if let text = model.failure(error) { store.show(text, isError: true) }
                }
            })
    }
}

/// The sender's square: a check when the row is selected, else the domain's icon, else the initial.
struct SenderAvatar: View {
    let initial: String
    let background: Color
    let domain: String?
    let client: PlimailClient?
    let chosen: Bool
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if chosen {
                Circle().fill(Color.primaryFill)
                    .frame(width: 40, height: 40)
                Image(systemName: "checkmark").font(.system(size: 17, weight: .bold)).foregroundStyle(Color.onPrimary)
            } else if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .frame(width: 40, height: 40)
                    .clipShape(Circle())
            } else {
                InitialAvatar(initial: initial, background: background)
            }
        }
        .frame(width: 40, height: 40)
        .accessibilityHidden(true)
        .task(id: domain) {
            guard let domain, let client else { image = nil; return }
            // While the row is on screen, a failed icon is asked again once its retry delay has passed.
            while !Task.isCancelled {
                if let found = await FaviconCache.shared.image(for: domain, client: client) {
                    image = found
                    return
                }
                image = nil
                guard let wait = await FaviconCache.shared.wait(for: domain), wait.isFinite else { return }
                try? await Task.sleep(for: .seconds(wait + 1))
            }
        }
    }
}

/// The icons of the session: images kept in memory, misses remembered by `FaviconMisses` (a 404 for the session,
/// a failure only for a minute, then ten). One request per domain at a time, and at most four at once: the
/// server fetches four misses per user at a time, and a longer queue there ran past the 30 s request timeout.
/// A fetch is not tied to the row that asked: a row scrolled away does not cancel it, so its answer is kept.
actor FaviconCache {
    static let shared = FaviconCache()
    private static let maxConcurrent = 4

    private var images: [String: UIImage] = [:]
    private var misses = FaviconMisses()
    private var inflight: [String: Task<UIImage?, Never>] = [:]
    private var running = 0
    private var queue: [CheckedContinuation<Void, Never>] = []

    func image(for domain: String, client: PlimailClient) async -> UIImage? {
        if let hit = images[domain] { return hit }
        if let pending = inflight[domain] { return await pending.value }
        if misses.wait(for: domain) != nil { return nil }
        let task = Task { await self.fetch(domain, client: client) }
        inflight[domain] = task
        return await task.value
    }

    /// nil when the domain may be asked now, else the seconds to wait (infinite for a definitive miss).
    func wait(for domain: String) -> TimeInterval? {
        images[domain] != nil ? nil : misses.wait(for: domain)
    }

    private func fetch(_ domain: String, client: PlimailClient) async -> UIImage? {
        await acquire()
        var result = await client.senderFavicon(domain: domain)
        release()
        var decoded: UIImage?
        if case .image(let data) = result {
            decoded = UIImage(data: data)
            if decoded == nil { result = .missing }
        }
        misses.record(result, for: domain)
        if let decoded { images[domain] = decoded }
        inflight[domain] = nil
        return decoded
    }

    private func acquire() async {
        if running < Self.maxConcurrent {
            running += 1
            return
        }
        await withCheckedContinuation { queue.append($0) }
    }

    /// The slot goes straight to the next waiter, if any.
    private func release() {
        if queue.isEmpty { running -= 1 } else { queue.removeFirst().resume() }
    }
}

struct MessageRow: View {
    let message: MessageSummary
    let index: Int
    let showsPreview: Bool
    /// The sender, or who the user's own mail went to (`MessageSummary.listName`).
    var name: String?
    /// Who the user's own mail went to: the row then shows "À : …" and the first one's icon, not the sender's.
    var recipients: [MailAddress]?
    /// Whether the row is in the selection: its avatar then shows a check.
    var chosen = false
    /// Where the sender's icon is fetched from; nil shows the initial only (previews, tests).
    var client: PlimailClient?
    /// The message's labels, under its subject.
    var labels: [MailLabel] = []
    /// The row is in a Drafts folder.
    var inDrafts = false
    /// A tap on the avatar: selects the row, as on the web.
    var onAvatarTap: (() -> Void)?
    /// At the accessibility text sizes a row takes several lines instead of cutting its text at one.
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.timeFormat) private var timeFormat

    private var lines: Int { typeSize.isAccessibilitySize ? 3 : 1 }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            SenderAvatar(
                initial: shownName.first.map { String($0).uppercased() } ?? message.senderInitial,
                background: index.isMultiple(of: 2) ? Color.selected : Color.lineStrong,
                domain: recipients != nil ? MessageSummary.faviconDomain(email: recipients?.first?.email) : message.faviconDomain,
                client: client, chosen: chosen
            )
            .contentShape(Circle())
            .onTapGesture { onAvatarTap?() }
            .overlay(alignment: .leading) {
                if !message.isRead, !chosen {
                    Circle().fill(Color.info).frame(width: 8, height: 8).offset(x: -12, y: -2)
                        .accessibilityLabel("Non lu")
                }
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(title)
                        .plimailFont(15, weight: weight)
                        .foregroundStyle(Color.ink)
                        .lineLimit(lines)
                        .truncationMode(.tail)
                    Spacer(minLength: 0)
                    // The icons and the date keep their width; the name gives way.
                    HStack(spacing: 6) {
                        if let marks = message.replyMarks, let label = marks.label {
                            HStack(spacing: 2) {
                                ForEach(marks.symbols, id: \.self) { symbol in
                                    Image(systemName: symbol).plimailFont(11).foregroundStyle(Color.ink2)
                                }
                            }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(Text(label))
                            .accessibilityIdentifier("rowReplyMarks")
                        }
                        if message.isStarred {
                            Image(systemName: "star.fill").plimailFont(11).foregroundStyle(Color.ink2)
                                .accessibilityLabel("Avec étoile")
                        }
                        if message.hasAttachments {
                            Image(systemName: "paperclip").plimailFont(12).foregroundStyle(Color.ink2)
                                .accessibilityLabel("Pièce jointe")
                        }
                        if let date = message.date {
                            Text(date.listLabel(timeFormat)).plimailFont(13).foregroundStyle(Color.ink2)
                                .lineLimit(1)
                        }
                    }
                    .fixedSize()
                    .layoutPriority(2)
                }
                Text(message.subject?.isEmpty == false ? message.subject! : String(localized: "(sans objet)"))
                    .plimailFont(15, weight: weight)
                    .foregroundStyle(Color.inkBody)
                    .lineLimit(lines)
                if showsPreview, let snippet = message.shownSnippet(inDrafts: inDrafts) {
                    Text(snippet)
                        .plimailFont(13)
                        .foregroundStyle(Color.ink2)
                        .lineLimit(lines)
                }
                LabelChips(labels: labels).padding(.top, labels.isEmpty ? 0 : 2)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(chosen ? Color.selected : Color.canvas)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private var weight: Font.Weight { message.isRead ? .regular : .semibold }

    private var shownName: String { name ?? message.sender }

    /// "À : Nom, Nom2 +2" for the user's own mail, the sender's name otherwise.
    private var title: String { recipients == nil ? shownName : String(localized: "À : \(shownName)") }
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
        sorted {
            let (a, b) = (FolderRules.displayRank($0), FolderRules.displayRank($1))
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

/// The discreet line over the list while the phone has no network, or when the server gave no newer list.
struct OfflineBanner: View {
    var text: LocalizedStringKey = "Hors ligne · courrier enregistré sur ce téléphone"
    var symbol = "wifi.slash"
    var identifier = "offlineBanner"

    var body: some View {
        Label(text, systemImage: symbol)
            .font(.footnote)
            .foregroundStyle(Color.ink2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 10))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(identifier)
    }
}

/// An icon over its label in the selection bar.
private struct SelectionLabel: View {
    let symbol: String
    let title: String

    var body: some View {
        VStack(spacing: 3) {
            Image(systemName: symbol).plimailFont(19).foregroundStyle(Color.ink).frame(height: 24)
            // Two lines at most, so "Marquer non lu" keeps its 11 pt in a fifth of the bar.
            Text(title).font(.system(size: 11)).foregroundStyle(Color.ink2).lineLimit(2).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity, minHeight: 52)
        .contentShape(Rectangle())
    }
}

private struct SelectionButton: View {
    let symbol: String
    let title: String
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) { SelectionLabel(symbol: symbol, title: title) }
            .buttonStyle(.plain)
            .accessibilityIdentifier(id)
    }
}
