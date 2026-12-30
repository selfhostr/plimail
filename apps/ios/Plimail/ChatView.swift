import PhotosUI
import PlimailKit
import SwiftUI
import UniformTypeIdentifiers

/// Tells the store what the user really sees of the chat: nothing behind another tab, another app or the lock screen, and
/// one post when one is open over its channel. From the stack itself, not from the screens' appearing and disappearing,
/// which do not always come in pairs.
private struct ChatSightReport: ViewModifier {
    let chat: ChatStore
    let sight: ChatSight
    let path: [ChatRoute]

    func body(content: Content) -> some View {
        content
            .onChange(of: sight, initial: true) { _, now in chat.see(now) }
            .onChange(of: path) { _, now in
                switch now.last {
                case .post(_, let post)?:
                    chat.openPost = post
                case .conversation(let id)?:
                    chat.openPost = nil
                    // Back on the list: what came while a post covered it is in view now.
                    if id == chat.openId { chat.markRead(id) }
                case nil:
                    chat.openPost = nil
                }
            }
    }
}

/// The Messagerie tab: the people of the user's organisation, its channels, its voice rooms and its bots, under a search. A
/// conversation shows its last message and its unread count, and opens on its thread. A user in no organisation sees why
/// the chat is closed to them.
struct ChatView: View {
    @Environment(MailStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.shellTabActive) private var tabActive
    @Environment(\.timeFormat) private var timeFormat
    @State private var path: [ChatRoute] = []
    @State private var sheet: NewChat?
    @State private var choosingNew = false
    @State private var roomSheet: RoomSheet?
    @State private var deletingRoom: ChatRoom?
    /// The conversation whose notifications, or whose name and people, are open over the list.
    @State private var settling: ConversationTarget?
    @State private var managing: ConversationTarget?
    @State private var removing: PendingChatRemoval?
    @State private var searching = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    /// « Voir tout le monde » was pressed.
    @State private var everyone = false
    /// The people without a conversation shown before that.
    private static let othersFirst = 10
    private let call = CallCenter.shared

    /// The sheet that makes a room (`room` nil) or changes one.
    private struct RoomSheet: Identifiable {
        let room: ChatRoom?
        var id: String { room?.id ?? "new" }
    }

    /// What the composer button opens.
    private enum NewChat: String, Identifiable {
        case direct, group
        var id: String { rawValue }
    }

    private struct ConversationTarget: Identifiable { let id: String }

    private var chat: ChatStore { store.chat }

    private var sight: ChatSight {
        ChatSight(tabActive: tabActive, appActive: scenePhase == .active, locked: model.locked)
    }

    var body: some View {
        NavigationStack(path: $path) {
            VStack(alignment: .leading, spacing: 0) {
                if !searching { header }
                if chat.phase == .ready { searchBar }
                content
            }
            .background(Color.canvas.ignoresSafeArea())
            .overlay(alignment: .bottomTrailing) {
                // Not over an open conversation: it would sit on the field.
                if path.isEmpty, !searching, chat.phase == .ready { composeButton }
            }
            .themedConfirmation(nil, isPresented: $choosingNew) {
                [
                    MenuAction(
                        title: String(localized: "Nouveau message"), symbol: "person", identifier: "newDirectAction"
                    ) { sheet = .direct },
                    MenuAction(
                        title: String(localized: "Nouveau groupe"), symbol: "person.2", identifier: "newGroupAction"
                    ) { sheet = .group },
                ]
            }
            .coversShellBar(!path.isEmpty || searching)
            .toolbar(.hidden, for: .navigationBar)
            .navigationTitle("Messagerie")
            .navigationDestination(for: ChatRoute.self) { route in
                switch route {
                case .conversation(let id):
                    ChatThreadView(conversationId: id, openPost: { path.append(.post(id, $0)) }).id(id)
                case .post(let id, let postId):
                    ChatThreadView(conversationId: id, postId: postId).id(postId)
                }
            }
        }
        .tint(Color.ink)
        // The first visit, and every return to the front: the push frames missed in the background are read again.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await chat.refresh()
        }
        .modifier(ChatSightReport(chat: chat, sight: sight, path: path))
        // A tapped notification opens its conversation (ChatLinkCenter, the app delegate).
        .onChange(of: ChatLinkCenter.shared.opening, initial: true) { _, id in
            guard let id else { return }
            path = [.conversation(id)]
            chat.notified += 1
            let message = ChatLinkCenter.shared.message
            ChatLinkCenter.shared.message = nil
            ChatLinkCenter.shared.opening = nil
            // A posts channel opens on the post the notification is about, when that message is a post (a reply does not
            // say which post it answers: the list stays).
            if let message {
                Task {
                    if chat.phase != .ready { await chat.refresh() }
                    guard path == [.conversation(id)],
                        let post = await chat.resolvePost(conversationId: id, messageId: message)
                    else { return }
                    path.append(.post(id, post))
                }
            }
        }
        .sheet(item: $sheet) { which in
            Group {
                switch which {
                case .direct:
                    ChatNewDirectSheet { conversation in
                        sheet = nil
                        path = [.conversation(conversation.id)]
                    }
                case .group:
                    ChatNewGroupSheet { conversation in
                        sheet = nil
                        path = [.conversation(conversation.id)]
                    }
                }
            }
            .environment(store)
        }
        .sheet(item: $settling) { target in
            ChatNotificationsSheet(conversationId: target.id).environment(store)
        }
        .sheet(item: $managing) { target in
            if let conversation = chat.conversation(target.id) {
                ChatGroupSheet(conversation: conversation) {}.environment(store)
            }
        }
        .chatRemovalConfirmation($removing)
        // Left or deleted, here or on another device: its sheets over the list have nothing to show any more.
        .onChange(of: chat.conversations.map(\.id)) { _, ids in
            if let target = settling, !ids.contains(target.id) { settling = nil }
            if let target = managing, !ids.contains(target.id) { managing = nil }
        }
        .sheet(item: $roomSheet) { target in
            RoomEditorSheet(room: target.room).environment(store)
        }
        .themedConfirmation(
            deletingRoom.map { String(localized: "Supprimer le salon vocal « \($0.name) » ?") },
            isPresented: Binding(get: { deletingRoom != nil }, set: { if !$0 { deletingRoom = nil } }),
            message: String(localized: "Les personnes connectées en seront déconnectées.")
        ) {
            guard let room = deletingRoom else { return [] }
            return [
                MenuAction(
                    title: String(localized: "Supprimer le salon vocal"), symbol: "trash", role: .destructive,
                    identifier: "roomDeleteConfirm"
                ) { Task { await delete(room) } }
            ]
        }
    }

    private func join(_ room: ChatRoom) {
        guard room.canJoin else {
            store.show(String(localized: "Ce salon est réservé à ses membres."), isError: true)
            return
        }
        call.join(room, chat: chat, client: store.client)
    }

    private func delete(_ room: ChatRoom) async {
        do {
            try await chat.deleteRoom(room.id)
        } catch let coded as ChatAPIError {
            store.show(coded.text, isError: true)
        } catch {
            store.show(String(localized: "Le salon n'a pas pu être supprimé."), isError: true)
        }
    }

    /// The same row as the Agenda's (`AgendaView.titleRow`): the avatar, the 22 pt title, a 44 pt line, the same paddings;
    /// like Courrier and Agenda it has no creation button at the right (the floating button does that).
    private var header: some View {
        HStack(spacing: 4) {
            ProfileAvatarButton(showsPhoto: true).padding(.leading, -6)
            TabHeaderTitle(text: String(localized: "Messagerie"), identifier: "chatTitle").padding(.leading, 2)
            Spacer(minLength: 8)
        }
        .frame(height: 44)
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 4)
    }

    /// The capsule of Courrier: a person first, then a channel, a room or a bot, among what the list holds.
    private var searchBar: some View {
        SearchCapsule(
            prompt: String(localized: "Rechercher une personne ou un salon"), hasMenu: false,
            tapIdentifier: "chatSearchButton", fieldIdentifier: "chatSearchField", text: $query, active: searching,
            focus: $searchFocused, onMenu: {},
            onOpen: {
                searching = true
                searchFocused = true
            },
            onBack: {
                searchFocused = false
                searching = false
                query = ""
            },
            onSubmit: { searchFocused = false })
            .padding(.bottom, 8)
    }

    /// The round button of Courrier and Agenda. Any member may create a group
    /// (and manages their own), so it offers a message or a group; without that right it opens a message straight away.
    private var composeButton: some View {
        FloatingButton(label: String(localized: "Nouveau message")) {
            if chat.canCreateGroups { choosingNew = true } else { sheet = .direct }
        }
        .accessibilityIdentifier("newDirectButton")
    }

    @ViewBuilder private var content: some View {
        switch chat.phase {
        case .idle, .loading:
            ProgressView().tint(Color.ink2).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed:
            EmptyState(text: String(localized: "Impossible de charger la messagerie."), symbol: "exclamationmark.triangle") {
                Task { await chat.refresh() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .noOrganisation:
            VStack(spacing: 12) {
                EmptyState(
                    text: String(localized: "Vous n'êtes dans aucune organisation."), symbol: "bubble.left.and.bubble.right")
                Text("Un administrateur de l'instance doit vous ajouter à une organisation pour ouvrir la messagerie.")
                    .plimailFont(13)
                    .foregroundStyle(Color.ink3)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 40)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityIdentifier("chatNoOrganisation")
        case .ready:
            list
        }
    }

    /// The people first, then the channels, the voice rooms, what is hidden and, at the very end, the bots.
    private var list: some View {
        let home = searching ? chat.home.matching(query) : chat.home
        let found = !(home.people.isEmpty && home.teams.isEmpty && home.rooms.isEmpty && home.botChannel == nil)
        return List {
            peopleSection(home)
            teamsSection(home)
            roomsSection(home)
            if home.hiddenCount > 0 {
                ChatHiddenSection(
                    conversations: home.hiddenConversations, rooms: home.hiddenRooms,
                    open: { path.append(.conversation($0)) }
                )
                .chatRowStyle()
            }
            botsSection(home)
            Color.clear.frame(height: 150).chatRowStyle()  // the last row stops above the round button
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 0)
        .reportsScroll()
        .refreshable { await Task { await chat.refresh() }.value }
        .scrollDismissesKeyboard(.immediately)
        .overlay {
            if searching {
                if !found { EmptyState(text: String(localized: "Aucun résultat."), symbol: "magnifyingglass") }
            } else if chat.conversations.isEmpty && home.people.isEmpty && !chat.roomsEnabled {
                EmptyState(
                    text: String(localized: "Aucune discussion. Écrivez à quelqu'un avec le bouton +."),
                    symbol: "bubble.left.and.bubble.right")
                .accessibilityIdentifier("chatEmpty")
            }
        }
    }

    /// Every member of the organisation: the conversations the user has first, then the others by name, the first ones only
    /// while they are many (the channels come after them).
    @ViewBuilder private func peopleSection(_ home: ChatHomeList) -> some View {
        if !home.people.isEmpty {
            let written = home.people.filter { $0.conversation?.isHidden == false }
            let others = home.people.filter { $0.conversation?.isHidden != false }
            let shown = everyone || searching ? others : Array(others.prefix(Self.othersFirst))
            SectionLabel(text: String(localized: "Personnes"), top: 4).chatRowStyle()
            ForEach(written + shown) { entry in
                if let conversation = entry.conversation, !conversation.isHidden {
                    row(conversation)
                } else {
                    ChatPersonRow(member: entry.member) { open(entry.member) }.chatRowStyle()
                }
            }
            if shown.count < others.count {
                Button { everyone = true } label: {
                    Text("Voir tout le monde (\(others.count))")
                        .plimailFont(14, weight: .medium)
                        .foregroundStyle(Color.info)
                        .padding(.horizontal, ChatRowMetrics.inset)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chatEveryone")
                .chatRowStyle()
            }
        }
    }

    @ViewBuilder private func teamsSection(_ home: ChatHomeList) -> some View {
        if !home.teams.isEmpty {
            SectionLabel(text: String(localized: "Salons"), top: home.people.isEmpty ? 4 : 14).chatRowStyle()
            ForEach(home.teams) { row($0) }
        }
    }

    /// Only a server that has voice rooms (`chat.me` says `features.rooms`): any other looks as it always did.
    @ViewBuilder private func roomsSection(_ home: ChatHomeList) -> some View {
        if chat.roomsEnabled, !searching || !home.rooms.isEmpty {
            if searching {
                SectionLabel(text: String(localized: "Salons vocaux"), top: 14).chatRowStyle()
            } else {
                RoomsHeader { roomSheet = RoomSheet(room: nil) }.chatRowStyle()
            }
            if home.rooms.isEmpty {
                Text("Aucun salon vocal.").plimailFont(14).foregroundStyle(Color.ink3)
                    .padding(.horizontal, ChatRowMetrics.inset).padding(.vertical, 6)
                    .accessibilityIdentifier("roomsEmpty")
                    .chatRowStyle()
            }
            ForEach(home.rooms) { roomRow($0) }
        }
    }

    private func roomRow(_ room: ChatRoom) -> some View {
        RoomRow(
            room: room, isCurrent: call.isActive && call.state.roomId == room.id, open: { join(room) },
            edit: { roomSheet = RoomSheet(room: room) }, delete: { deletingRoom = room },
            extraSections: ChatHomeMenu.roomSections(room, store: store)
        )
        .chatRowStyle()
    }

    /// The bots, each a person of the list, as on the web: they share one conversation, whose last message and count are said
    /// once, on the first.
    @ViewBuilder private func botsSection(_ home: ChatHomeList) -> some View {
        if let channel = home.botChannel {
            SectionLabel(text: String(localized: "Bots"), top: 14).chatRowStyle()
            row(channel, title: home.bots.first?.name)
            ForEach(home.bots.dropFirst()) { bot in
                ChatBotRow(name: bot.name) { path.append(.conversation(channel.id)) }.chatRowStyle()
            }
        }
    }

    /// A tap on a person with no conversation yet: it is created, as « Nouveau message » does, and opens.
    private func open(_ member: ChatMember) {
        Task {
            do {
                let conversation = try await chat.openDirect(with: member)
                path.append(.conversation(conversation.id))
            } catch {
                store.show(String(localized: "La conversation n'a pas pu être ouverte."), isError: true)
            }
        }
    }

    private func row(_ conversation: ChatConversation, title: String? = nil) -> some View {
        ChatRowView(conversation: conversation, title: title ?? conversation.name, me: chat.userId)
            .contentShape(Rectangle())
            .onTapGesture { path.append(.conversation(conversation.id)) }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("chat-\(conversation.name)")
            .themedContextMenu {
                ChatHomeMenu.sections(
                    conversation, store: store,
                    notifications: { settling = ConversationTarget(id: conversation.id) },
                    manage: { managing = ConversationTarget(id: conversation.id) },
                    remove: { removing = PendingChatRemoval($0, conversation) })
            }
            .chatRowStyle()
    }
}

/// The measures every row of the Messagerie shares: a person, a channel, a voice room, a bot.
enum ChatRowMetrics {
    static let inset: CGFloat = 16
    static let disc: CGFloat = 44
    /// Between the disc and the text.
    static let gap: CGFloat = 12
    static let height: CGFloat = 64
}

/// The disc of a channel or a voice room: its sign, white on the colour its id gives (`ChannelColor`), the same on every
/// client. Paler when the channel is muted.
struct ChannelDisc<Sign: View>: View {
    let id: String
    var size: CGFloat = ChatRowMetrics.disc
    var pale = false
    @ViewBuilder let sign: Sign

    var body: some View {
        sign
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Color(uiColor: UIColor(hex: ChannelColor.hex(of: id))), in: Circle())
            .opacity(pale ? 0.45 : 1)
            .accessibilityHidden(true)
    }
}

/// The round mark of a conversation: a `#` on its colour for a channel, the person's photo or initial with their status
/// dot.
struct ChatAvatar: View {
    let conversation: ChatConversation
    var size: CGFloat = ChatRowMetrics.disc

    var body: some View {
        Group {
            switch conversation.kind {
            case .team where conversation.isBotChannel:
                BotDisc(size: size)
            case .team:
                ChannelDisc(id: conversation.id, size: size, pale: conversation.isMuted) {
                    Text("#").font(.system(size: size * 0.42, weight: .semibold))
                }
            case .direct:
                ChatPerson(
                    initial: conversation.peer?.initial ?? "?", userId: conversation.peer?.id, size: size,
                    fallbackOnline: conversation.peer?.online == true)
            }
        }
        .accessibilityHidden(true)
    }
}

/// The disc of a bot: it has no photo.
struct BotDisc: View {
    var size: CGFloat = ChatRowMetrics.disc

    var body: some View {
        Image(systemName: "terminal")
            .font(.system(size: size * 0.4, weight: .medium))
            .foregroundStyle(Color.ink2)
            .frame(width: size, height: size)
            .background(Color.surface2, in: Circle())
            .accessibilityHidden(true)
    }
}

private struct ChatRowView: View {
    let conversation: ChatConversation
    /// The conversation's name, or the bot's for the channel of the bots.
    let title: String
    let me: String?
    @Environment(\.timeFormat) private var timeFormat
    @Environment(MailStore.self) private var store

    /// The bot channel is quiet: no count, a softer look, unless someone mentioned the user there.
    private var unread: Int { ChatStore.counted(conversation) }
    private var quiet: Bool { conversation.isBotChannel }

    var body: some View {
        HStack(spacing: ChatRowMetrics.gap) {
            ChatAvatar(conversation: conversation)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(title)
                        .plimailFont(16, weight: unread > 0 ? .semibold : .regular)
                        .foregroundStyle((quiet || conversation.isMuted) && unread == 0 ? Color.ink2 : Color.ink)
                        .lineLimit(1)
                    if conversation.peer?.isExternal == true { ExternalTag() }
                    if conversation.isMuted { MutedMark() }
                    if store.chat.typing(conversation.id).isEmpty == false { TypingDots() }
                    Spacer(minLength: 0)
                    if let at = conversation.lastMessageAt {
                        Text(at.listLabel(timeFormat))
                            .plimailFont(12, weight: unread > 0 ? .semibold : .regular)
                            .foregroundStyle(unread > 0 ? Color.ink : Color.ink2)
                    }
                }
                HStack(alignment: .center, spacing: 8) {
                    Text(previewText)
                        .plimailFont(14)
                        .foregroundStyle(unread > 0 ? Color.inkBody : Color.ink2)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if unread > 0 {
                        UnreadBadge(count: unread)
                    } else if conversation.showsNewChannelDot {
                        NewDot(label: String(localized: "Nouveau salon"))
                    } else if conversation.hasNewWhileQuiet {
                        NewDot()
                    }
                }
            }
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: ChatRowMetrics.height, alignment: .leading)
        }
        .padding(.horizontal, ChatRowMetrics.inset)
    }

    private var previewText: String {
        guard let preview = conversation.lastMessage else {
            return conversation.lastMessageAt == nil ? String(localized: "Aucun message") : ""
        }
        let text = preview.excerpt
        // A team's preview names the author; a direct message's, or a bot's own, does not repeat the name above it.
        guard conversation.kind == .team, preview.authorName != title else {
            return preview.authorId == me ? String(localized: "Vous : \(text)") : text
        }
        let who = preview.authorId == me && preview.authorId != nil ? String(localized: "Vous") : preview.authorName
        return "\(who) : \(text)"
    }
}

/// A bot after the first: another way into the conversation they share.
private struct ChatBotRow: View {
    let name: String
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: ChatRowMetrics.gap) {
                BotDisc()
                Text(name).plimailFont(16).foregroundStyle(Color.ink2).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, ChatRowMetrics.inset)
            .frame(maxWidth: .infinity, minHeight: ChatRowMetrics.height, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chatBot-\(name)")
    }
}

extension View {
    /// A row of the Messagerie's lists: like `listRowStyle`, without a ground of its own.
    func chatRowStyle() -> some View {
        listRowInsets(EdgeInsets()).listRowSeparator(.hidden).listRowBackground(Color.clear)
    }
}

struct UnreadBadge: View {
    let count: Int

    var body: some View {
        Text(count > 99 ? "99+" : "\(count)")
            .font(.system(size: 12, weight: .bold))
            .foregroundStyle(Color.onAccent)
            .padding(.horizontal, 6)
            .frame(minWidth: 20, minHeight: 20)
            .background(Color.info, in: Capsule())
            .fixedSize()
            .accessibilityLabel(String(localized: "\(count) non lus"))
    }
}

// MARK: Thread

/// One conversation: the bubbles (the user's on the right in the ink colour, the others on the grey ground), a
/// person's run of messages grouped with the time once under the last, files, GIFs and reactions on the messages, the
/// composer under them.
struct ChatThreadView: View {
    let conversationId: String
    /// The open post of a posts channel (nil: the channel's list, or an ordinary thread).
    var postId: String?
    /// Opens a post of the list (it is pushed on the stack).
    var openPost: (String) -> Void = { _ in }
    @Environment(MailStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.timeFormat) private var timeFormat
    @State private var draft = ""
    @State private var files: [ChatDraftFile] = []
    @State private var sending = false
    @State private var progress: Double?
    @State private var loadingOlder = false
    @State private var actions: ChatMessage?
    @State private var editing: ChatMessage?
    @State private var managing = false
    @State private var settling = false
    @State private var showingPerson = false
    @State private var misplaced: ChatBotMatch?
    @State private var misplacedText = ""
    @State private var reactionNames: ChatReaction?
    @Environment(\.dismiss) private var leave
    @Environment(\.scenePhase) private var scenePhase
    @State private var viewing: ViewedImage?
    @State private var openedFile: OpenedFile?
    /// The copy the preview shows, to remove once it closes.
    @State private var shownCopy: URL?
    @State private var pickingGif = false
    @State private var pickingPhoto = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var pickingFile = false
    @State private var takingPhoto = false
    /// The voice recorder, while one is open: it takes the place of the composer's field.
    @State private var recorder: VoiceRecorderModel?
    /// The message being answered (never in a posts channel), and the one a tap on a reply asked to see.
    @State private var replying: ChatReplyDraft?
    @State private var jump: JumpRequest?
    @FocusState private var focused: Bool
    @FocusState private var titleFocused: Bool
    /// The title of the post being written (a posts channel's composer).
    @State private var postTitle = ""
    @State private var deletingRow: ChatPostSummary?
    @State private var deletingOpenPost = false
    @State private var editingOpenPost = false
    /// A post was opened from the list: the list leaving the screen is not the user leaving the channel.
    @State private var postOpened = false

    /// What the screen is: an ordinary thread, the posts list of a posts channel, or one post with its replies. An older
    /// server (no `posts` on the conversation) stays on the thread.
    private enum Mode: Hashable { case messages, posts, post }
    private var mode: Mode { postId != nil ? .post : (conversation?.isPostsChannel == true ? .posts : .messages) }

    /// A message to bring to the middle of the screen; `turn` makes a second tap on the same reply a new request.
    private struct JumpRequest: Equatable {
        let id: String
        let turn: Int
    }

    struct ViewedImage: Identifiable {
        let path: String
        let title: String
        var id: String { path }
    }

    struct OpenedFile: Identifiable {
        let url: URL
        var id: URL { url }
    }

    private var chat: ChatStore { store.chat }
    private var conversation: ChatConversation? { chat.conversation(conversationId) }
    private var messages: [ChatMessage] { chat.threads[conversationId] ?? [] }
    /// The posts list: the row at the top of the screen, and whether its end (the newest post) is on the screen.
    @State private var postsTop: String?
    @State private var atNewest = true
    /// The row that was at the top when a post opened over the list. It goes with this screen: a channel entered anew opens
    /// on its newest post.
    @State private var postsPlace: String?
    /// The post over the list is one just published here.
    @State private var postPublished = false
    private var detail: ChatPostDetail? { postId.flatMap { chat.postDetails[$0] } }

    /// Under a direct message's name: what the person shows.
    private var headerLine: String? {
        guard let peer = conversation?.peer else { return nil }
        let status = chat.status(of: peer.id, fallbackOnline: peer.online)
        return status == .offline ? nil : PresenceDot.title(status)
    }

    @ViewBuilder private var content: some View {
        switch mode {
        case .messages: messagesContent
        case .posts: postsContent
        case .post: postContent
        }
    }

    @ViewBuilder private var messagesContent: some View {
        let rows = ChatThread.rows(messages, me: chat.userId)
        // Only once the message is among the rows of this very drawing: the scroll view then knows it, however long the
        // page took to come.
        let ready = jump.flatMap { wanted in messages.contains { $0.id == wanted.id } ? wanted : nil }
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 0) {
                    if chat.hasOlder[conversationId] == true {
                        Button {
                            Task { await older(proxy) }
                        } label: {
                            Text(loadingOlder ? String(localized: "Chargement…") : String(localized: "Messages précédents"))
                                .plimailFont(13, weight: .medium)
                                .foregroundStyle(Color.info)
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .disabled(loadingOlder)
                        .accessibilityIdentifier("chatOlderButton")
                    }
                    ForEach(rows) { row in
                        if let day = row.dayHeader { DayLabel(date: day) }
                        BubbleRow(
                            row: row, showsName: conversation?.kind == .team,
                            reply: ChatReplies.shown(for: row.message, among: messages, members: chat.members),
                            openReply: { reply in Task { await openOriginal(reply) } },
                            openImage: { view(path: $0, title: $1) },
                            openFile: { attachment in Task { await open(attachment) } },
                            voiceTranscription: chat.features.voiceTranscription,
                            summarize: { attachment in try await chat.summarize(attachment, of: row.message) },
                            react: { emoji in Task { await react(emoji, on: row.message) } },
                            showActions: { if !row.message.isDeleted { actions = row.message } },
                            showNames: { reactionNames = $0 },
                            removePreview: previewRemover(row.message)
                        )
                        .background {
                            // The row exists now (rows are lazy, the first scroll went by estimated heights): centred for good.
                            if ready?.id == row.id {
                                Color.clear.onAppear {
                                    proxy.scrollTo(row.id, anchor: .center)
                                    jump = nil
                                }
                            }
                        }
                        .id(row.id)
                    }
                    if chat.detached.contains(conversationId) {
                        Button {
                            // The old page stays until the newest messages are here; the list then goes to its end below.
                            Task { await chat.loadThread(conversationId) }
                        } label: {
                            Text("Revenir aux derniers messages")
                                .plimailFont(13, weight: .medium).foregroundStyle(Color.info)
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .accessibilityIdentifier("chatBackToNewest")
                    }
                    Color.clear.frame(height: 8).id("bottom")
                }
                .padding(.horizontal, 12)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            // Beside the messages: what can be tapped in the thread keeps its own tap.
            .onTapGesture { closeKeyboard() }
            .onChange(of: messages.last?.id) {
                // A page read around an old message stays where the user was brought.
                guard !chat.detached.contains(conversationId) else { return }
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .onChange(of: ready) { _, wanted in
                if let wanted { proxy.scrollTo(wanted.id, anchor: .center) }
            }
            .overlay {
                if chat.threads[conversationId] != nil, messages.isEmpty {
                    EmptyState(text: String(localized: "Aucun message. Dites bonjour."), symbol: "bubble.left")
                        .accessibilityIdentifier("chatThreadEmpty")
                }
            }
        }
    }

    // MARK: Posts channel

    /// What a screen of posts shows while nothing is there: reading, failed (with a retry), or empty.
    @ViewBuilder private func postsState(_ load: ChatStore.PostsLoad?, empty: Bool, text: String, retry: @escaping () -> Void)
        -> some View
    {
        if empty {
            switch load {
            case .failed:
                EmptyState(text: ChatPostWords.loadError, symbol: "exclamationmark.triangle", retry: retry)
                    .accessibilityIdentifier("postsError")
            case .ready:
                EmptyState(text: text, symbol: "text.bubble").accessibilityIdentifier("postsEmpty")
            default:
                ProgressView().accessibilityLabel(String(localized: "Chargement…")).accessibilityIdentifier("postsLoading")
            }
        }
    }

    /// The list of posts: by day of last activity, the newest at the bottom next to the field like messages (the API's
    /// order is turned here), older pages loading at the top without a jump, a long press for the delete tool. The channel
    /// opens on its newest post; back from an open post the user finds their place again; a round arrow goes to the newest.
    private var postsContent: some View {
        let list = chat.postLists[conversationId] ?? []
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if chat.postsHasMore[conversationId] == true {
                        Button {
                            Task { await loadOlderPosts(proxy) }
                        } label: {
                            Text(ChatPostWords.more).plimailFont(13, weight: .medium).foregroundStyle(Color.info)
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .disabled(loadingOlder)
                        .accessibilityIdentifier("postsOlderButton")
                        // Only once the user has scrolled up: the first layout of the list may build this row too, and a
                        // page read then would move them away from the newest post.
                        .onAppear { if !atNewest { Task { await loadOlderPosts(proxy) } } }
                    }
                    ForEach(ChatPostList.chronological(list)) { day in
                        PostDayHeader(date: day.date)
                        ForEach(day.posts) { post in
                            VStack(spacing: 0) {
                                PostRowView(post: post, time: timeFormat.time(post.lastActivityAt))
                                    .onTapGesture {
                                        postOpened = true
                                        openPost(post.id)
                                    }
                                    .themedContextMenu(isEnabled: rowPrompt(post) != nil || mayEdit(post)) {
                                        [MenuSection(rowActions(post))]
                                    }
                                RowDivider()
                            }
                            .id(post.id)
                        }
                    }
                }
                .scrollTargetLayout()
                // How far the end of the list is under the screen. Measured rather than told by the last row appearing: rows
                // also "disappear" when a post is opened over the list, and the newest row changes with every reply.
                .onGeometryChange(for: Bool.self) { geometry in
                    guard let seen = geometry.bounds(of: .scrollView) else { return true }
                    return ChatPostList.isAtNewest(contentHeight: geometry.size.height, visibleBottom: seen.maxY)
                } action: { atNewest = $0 }
            }
            .defaultScrollAnchor(.bottom)
            .scrollPosition(id: $postsTop, anchor: .top)
            .scrollDismissesKeyboard(.interactively)
            .onAppear {
                switch ChatPostList.opening(saved: postsPlace, in: list) {
                case .back(let post)?: postsTop = post
                case .newest(let post)?: proxy.scrollTo(post, anchor: .bottom)
                case nil: break
                }
            }
            .onDisappear {
                postsPlace = ChatPostList.position(top: postsTop, newestVisible: atNewest, published: postPublished)
            }
            // The first posts to come, one that arrives while the newest is in view, or the user's own, bring the list down.
            .onChange(of: list.first?.id) { before, id in
                guard let id, ChatPostList.follows(before: before, newest: list.first, atNewest: atNewest, me: chat.userId)
                else { return }
                if before == nil { proxy.scrollTo(id, anchor: .bottom) } else { withAnimation { proxy.scrollTo(id, anchor: .bottom) } }
            }
            // A notification opened the channel while it was already there.
            .onChange(of: chat.notified) {
                postsPlace = nil
                if let newest = list.first?.id { proxy.scrollTo(newest, anchor: .bottom) }
            }
            .overlay(alignment: .bottomTrailing) {
                if !atNewest, let newest = list.first?.id {
                    Button {
                        withAnimation { proxy.scrollTo(newest, anchor: .bottom) }
                    } label: {
                        Image(systemName: "arrow.down").plimailFont(16, weight: .semibold).foregroundStyle(Color.ink)
                            .frame(width: 44, height: 44)
                            .background(Color.surface2, in: Circle())
                            .overlay(Circle().stroke(Color.line, lineWidth: 1))
                    }
                    .padding(16)
                    .accessibilityLabel(String(localized: "Aller au dernier post"))
                    .accessibilityIdentifier("postsToNewest")
                }
            }
            .overlay {
                postsState(chat.postsLoad[conversationId], empty: list.isEmpty, text: ChatPostWords.none) {
                    Task { await chat.loadPosts(conversationId) }
                }
            }
        }
    }

    private func readPostsAgain() async {
        if let postId { await chat.loadPost(conversationId, postId) } else { await chat.loadPosts(conversationId) }
    }

    /// The next page of older posts. The scroll view keeps the row at the top where it is; when that row was the button
    /// itself or the oldest post, the older ones would take its place, so the oldest post is put back at the top.
    private func loadOlderPosts(_ proxy: ScrollViewProxy) async {
        guard !loadingOlder else { return }
        loadingOlder = true
        let oldest = chat.postLists[conversationId]?.last?.id
        await chat.loadMorePosts(conversationId)
        loadingOlder = false
        if let oldest, postsTop == nil || postsTop == oldest { proxy.scrollTo(oldest, anchor: .top) }
    }

    /// One post: its heading, its body (without the heading line), then its replies, oldest first.
    private var postContent: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 0) {
                    if let detail {
                        if !detail.post.isDeleted { PostHeadingView(detail: detail) }
                        VStack(spacing: 0) {
                            ForEach(ChatThread.rows([detail.shownPost], me: chat.userId)) { row in
                                bubbleRow(row)
                            }
                        }
                        .padding(.horizontal, 12)
                        if !detail.replies.isEmpty {
                            Text(ChatPostWords.replies(detail.replies.count))
                                .plimailFont(13, weight: .semibold).foregroundStyle(Color.ink2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 16).padding(.top, 18).padding(.bottom, 2)
                                .accessibilityAddTraits(.isHeader)
                        }
                        VStack(spacing: 0) {
                            ForEach(ChatThread.rows(detail.replies, me: chat.userId)) { row in
                                if let day = row.dayHeader { DayLabel(date: day) }
                                bubbleRow(row)
                            }
                        }
                        .padding(.horizontal, 12)
                    }
                    Color.clear.frame(height: 8).id("bottom")
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .onTapGesture { closeKeyboard() }
            .onChange(of: detail?.replies.last?.id) {
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .overlay {
                if let postId {
                    postsState(chat.postLoad[postId], empty: detail == nil, text: ChatPostWords.loadError) {
                        Task { await chat.loadPost(conversationId, postId) }
                    }
                }
            }
        }
    }

    /// A message row as the thread draws it (reactions, files, the long press), for the open post and its replies.
    private func bubbleRow(_ row: ChatRow) -> some View {
        BubbleRow(
            row: row, showsName: true,
            openImage: { view(path: $0, title: $1) },
            openFile: { attachment in Task { await open(attachment) } },
            voiceTranscription: chat.features.voiceTranscription,
            summarize: { attachment in try await chat.summarize(attachment, of: row.message) },
            react: { emoji in Task { await react(emoji, on: row.message) } },
            showActions: { if !row.message.isDeleted { actions = row.message } },
            showNames: { reactionNames = $0 },
            markdown: true,
            removePreview: previewRemover(row.message)
        )
        .id(row.id)
    }

    /// Takes a link card off the user's own message (nil: not theirs, so the card has no such choice).
    private func previewRemover(_ message: ChatMessage) -> ((ChatLinkPreview) -> Void)? {
        guard message.canRemovePreviews(by: chat.userId) else { return nil }
        return { preview in
            Task {
                do { try await chat.removePreview(preview, of: message) } catch { fail(error) }
            }
        }
    }

    /// What deleting a row of the list asks (see `ChatDeleteRights`), nil when the user may not.
    private func rowPrompt(_ post: ChatPostSummary) -> ChatDeletePrompt? {
        guard let conversation else { return nil }
        return ChatDeleteRights.prompt(
            forPost: post, in: conversation, userId: chat.userId, isAdmin: chat.me?.isAdmin == true,
            mineWebhooks: chat.mineWebhooks[conversationId] ?? [])
    }

    /// The long press of a row: « Modifier » for its author (the post opens with its editor), then the delete tool.
    private func rowActions(_ post: ChatPostSummary) -> [MenuAction] {
        var list: [MenuAction] = []
        if mayEdit(post) {
            list.append(
                MenuAction(title: ChatPostEdit.title, symbol: "pencil", identifier: "postRowEdit") {
                    chat.pendingEdit = post.id
                    postOpened = true
                    openPost(post.id)
                })
        }
        if rowPrompt(post) != nil {
            list.append(
                MenuAction(
                    title: ChatPostWords.deletePost, symbol: "trash", role: .destructive, identifier: "postRowDelete"
                ) { deletingRow = post })
        }
        return list
    }

    /// Saves the editor of the open post; returns what to tell the user when it failed (the sheet stays, nothing is lost).
    private func savePost(_ post: ChatMessage, text: String, title: String?, expected: ChatEditStamp?) async -> PostSaveResult {
        do {
            try await chat.editPost(post, text: text, title: title, expected: expected)
            return .saved
        } catch {
            if ChatPostEdit.isConflict(error) { return .conflict }
            return .failed(model.failure(error) ?? ChatPostEdit.failed)
        }
    }

    private func removeRow(_ post: ChatPostSummary) async {
        do {
            try await chat.deletePost(post, in: conversationId)
        } catch {
            fail(error)
        }
    }

    /// The top line, as the one of an open mail: the way back, who or what the conversation is, and its buttons.
    private var header: some View {
        HStack(spacing: 0) {
            BackButton(identifier: "chatBackButton") { leave() }
                .padding(.leading, 4)
            if let conversation {
                avatar(conversation).padding(.leading, 6).padding(.trailing, 14)
            }
            VStack(alignment: .leading, spacing: 0) {
                Text(threadTitle)
                    .plimailFont(16, weight: .semibold).foregroundStyle(Color.ink).lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("chatThreadTitle")
                if let line = headerLine {
                    Text(line).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                        .accessibilityIdentifier("chatThreadSubtitle")
                }
            }
            .contentShape(Rectangle())
            .onTapGesture { if conversation?.peer != nil { showingPerson = true } }
            Spacer(minLength: 8)
            headerButtons.padding(.trailing, 4)
        }
        .frame(minHeight: 52)
    }

    /// The person's photo opens their profile; a channel has its disc.
    @ViewBuilder private func avatar(_ conversation: ChatConversation) -> some View {
        if let peer = conversation.peer {
            Button { showingPerson = true } label: { ChatAvatar(conversation: conversation, size: 36) }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Profil de \(peer.name)"))
                .accessibilityIdentifier("chatThreadAvatar")
        } else {
            ChatAvatar(conversation: conversation, size: 36)
        }
    }

    @ViewBuilder private var headerButtons: some View {
        if mode == .post, let post = detail?.post {
            let editable = mayEdit(post)
            if editable {
                IconButton(symbol: "pencil", label: ChatPostEdit.title) { editingOpenPost = true }
                    .accessibilityIdentifier("postEdit")
            }
            let deletable = deletePrompt(post) != nil
            if editable || deletable {
                ThemedMenu(actions: {
                    var list: [MenuAction] = []
                    if editable {
                        list.append(
                            MenuAction(title: ChatPostEdit.title, symbol: "pencil", identifier: "postMenuEdit") {
                                editingOpenPost = true
                            })
                    }
                    if deletable {
                        list.append(
                            MenuAction(
                                title: ChatPostWords.deletePost, symbol: "trash", role: .destructive, identifier: "postDelete"
                            ) { deletingOpenPost = true })
                    }
                    return list
                }) {
                    Image(systemName: "ellipsis").plimailFont(20).foregroundStyle(Color.ink)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(String(localized: "Plus d'actions"))
                .accessibilityIdentifier("postMenu")
            }
        }
        if mode != .post, let conversation {
            if chat.canManage(conversation) {
                IconButton(symbol: "person.2", label: String(localized: "Gérer le groupe")) { managing = true }
                    .accessibilityIdentifier("chatManageGroup")
            }
            IconButton(symbol: conversation.isMuted ? "bell.slash" : "bell", label: String(localized: "Notifications")) {
                settling = true
            }
            .accessibilityIdentifier("chatSettings")
        }
    }

    private var threadTitle: String {
        if mode == .post { return detail?.title ?? ChatPostWords.noTitle }
        return conversation?.name ?? ""
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            content
        }
        .background(Color.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            // Nobody answers a post that is not there (yet) or is deleted.
            if mode != .post || detail?.post.isDeleted == false { composer }
        }
        .navigationBarBackButtonHidden(true)
        .toolbar(.hidden, for: .navigationBar)
        .background(PopGestureEnabler())
        .task(id: mode) {
            chat.openId = conversationId
            switch mode {
            case .messages:
                // A command sent here instead of where it was typed: the text is in the field.
                if let carried = chat.takeCarriedDraft(for: conversationId), draft.isEmpty { draft = carried }
                chat.forgetOldPage(conversationId)
                await chat.loadThread(conversationId)
            case .posts:
                // Reading the channel marks it read, as a thread does: its newest messages are read too.
                async let posts: Void = chat.loadPosts(conversationId)
                await chat.loadThread(conversationId)
                await posts
            case .post:
                if let postId { await chat.loadPost(conversationId, postId) }
            }
        }
        .onAppear {
            postOpened = false
            postPublished = false
            if mode != .messages { chat.openId = conversationId }
        }
        .onDisappear {
            // A post keeps the channel open (the list under it is still the channel); the list leaving for a post too.
            if mode != .post, !postOpened, chat.openId == conversationId { chat.openId = nil }
            VoicePlayback.shared.stop()
            recorder?.cancel()
            recorder = nil
        }
        // Leaving the screen finishes the file at once (an unfinished MP4 cannot be played): the user finds the take.
        // Back in front: the live events of the meantime are not replayed, the posts are read again. The messages are too,
        // once the user really sees them (ChatStore.see).
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { recorder?.appWentToBackground() }
            if phase == .active, mode != .messages { Task { await readPostsAgain() } }
        }
        .sheet(item: $actions) { message in
            let canEdit = mayEdit(message)
            let prompt = deletePrompt(message)
            let canReply = mode == .messages && conversation?.isPostsChannel != true
            ChatMessageActions(
                message: message, canEdit: canEdit, deletePrompt: prompt, react: { emoji in Task { await react(emoji, on: message) } },
                // The post itself is edited in its own editor (title and content); a reply, like a message.
                edit: {
                    if mode == .post, message.parentId == nil { editingOpenPost = true } else { startEditing(message) }
                },
                delete: { Task { await remove(message) } },
                reply: canReply ? { startReplying(to: message) } : nil
            )
            .presentationDetents([
                .height(ChatMessageActions.height(for: message, canEdit: canEdit, canDelete: prompt != nil, canReply: canReply)),
                .large,
            ])
            .presentationDragIndicator(.visible)
        }
        .themedConfirmation(
            deletingRow.flatMap(rowPrompt)?.title, isPresented: Binding(get: { deletingRow != nil }, set: { if !$0 { deletingRow = nil } }),
            message: deletingRow.flatMap(rowPrompt)?.text
        ) {
            guard let post = deletingRow else { return [] }
            return [
                MenuAction(title: String(localized: "Supprimer"), symbol: "trash", role: .destructive, identifier: "postRowDeleteConfirm") {
                    Task { await removeRow(post) }
                }
            ]
        }
        .themedConfirmation(
            detail.flatMap { deletingOpenPost ? deletePrompt($0.post)?.title : nil },
            isPresented: $deletingOpenPost,
            message: detail.flatMap { deletePrompt($0.post)?.text }
        ) {
            guard let post = detail?.post else { return [] }
            return [
                MenuAction(title: String(localized: "Supprimer"), symbol: "trash", role: .destructive, identifier: "postDeleteConfirm") {
                    Task {
                        await remove(post)
                        leave()
                    }
                }
            ]
        }
        .sheet(isPresented: $editingOpenPost) {
            if let detail {
                PostEditSheet(detail: detail, current: { self.detail }) { text, title, expected in
                    await savePost(detail.post, text: text, title: title, expected: expected)
                }
                    .presentationDetents([.large])
            }
        }
        // « Modifier » on a row of the list opens the post with its editor.
        .onChange(of: detail?.post.id, initial: true) { _, id in
            guard mode == .post, id != nil, chat.pendingEdit == postId, let detail,
                mayEdit(detail.post)
            else { return }
            chat.pendingEdit = nil
            editingOpenPost = true
        }
        .sheet(item: $reactionNames) { reaction in
            ChatReactionNames(reaction: reaction, me: chat.userId)
                .presentationDetents([.height(190), .medium])
                .presentationDragIndicator(.visible)
        }
        .themedConfirmation(
            misplaced.map { _ in String(localized: "Les commandes se tapent dans #\(chat.botChannel?.name ?? "bots")") },
            isPresented: Binding(get: { misplaced != nil }, set: { if !$0 { misplaced = nil } }),
            message: String(localized: "Les bots ne lisent que ce salon : ici, personne ne répondra.")
        ) {
            guard misplaced != nil, let channel = chat.botChannel else { return [] }
            let text = misplacedText
            return [
                MenuAction(
                    title: String(localized: "Aller dans #\(channel.name)"), symbol: "terminal",
                    identifier: "botGoToChannel"
                ) {
                    chat.carryDraft(text, to: channel.id)
                    draft = ""
                    ChatLinkCenter.shared.opening = channel.id
                },
                MenuAction(
                    title: String(localized: "Envoyer ici quand même"), symbol: "paperplane",
                    identifier: "botSendHere"
                ) { Task { await send(skippingBotCheck: true) } },
            ]
        }
        .sheet(isPresented: $settling) {
            ChatNotificationsSheet(conversationId: conversationId) { leave() }.environment(store)
        }
        .sheet(isPresented: $showingPerson) {
            if let peer = conversation?.peer { ChatPersonSheet(person: chat.person(peer.id) ?? peer).environment(store) }
        }
        .sheet(isPresented: $managing) {
            if let conversation {
                ChatGroupSheet(conversation: conversation) {}
                    .environment(store)
            }
        }
        // The group was deleted (here or by someone who may): there is nothing left to show.
        .onChange(of: conversation == nil) { _, gone in
            if gone, chat.phase == .ready { leave() }
        }
        .sheet(isPresented: $pickingGif) {
            ChatGifSheet { gif in
                pickingGif = false
                Task { await sendGif(gif) }
            }
            .environment(store)
        }
        .fullScreenCover(item: $viewing) { image in ChatImageViewer(path: image.path, title: image.title) }
        .sheet(item: $openedFile, onDismiss: { shownCopy.map(AttachmentFile.remove); shownCopy = nil }) { file in FilePreview(url: file.url, onShare: { shownCopy = nil }) }
        .photosPicker(isPresented: $pickingPhoto, selection: $photoItems, maxSelectionCount: 10, matching: .images)
        .onChange(of: photoItems) { _, items in Task { await addPhotos(items) } }
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { addFiles(urls) }
        }
        .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker { image in
                takingPhoto = false
                if let image, let data = image.jpegData(compressionQuality: 0.85) {
                    attach(ChatDraftFile.image(data, filename: "Photo.jpg", contentType: "image/jpeg"))
                }
            }
            .ignoresSafeArea()
        }
    }

    private func older(_ proxy: ScrollViewProxy) async {
        guard let first = messages.first?.id else { return }
        loadingOlder = true
        await chat.loadOlder(conversationId)
        loadingOlder = false
        proxy.scrollTo(first, anchor: .top)
    }

    // MARK: Composer

    private var canSend: Bool {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        // A post says what is missing when « Publier » is pressed (the title, the text): the button stays available.
        if mode == .posts { return !sending && text.utf16.count <= 4000 }
        if let editing {
            // An empty text is allowed only on a message that carries files; the same text changes nothing.
            return (!text.isEmpty || !editing.attachments.isEmpty) && text != editedText(editing).trimmingCharacters(in: .whitespacesAndNewlines)
                && !sending && text.utf16.count <= 4000
        }
        return (!text.isEmpty || !files.isEmpty) && !sending && text.utf16.count <= 4000
    }

    /// The field's placeholder (and its spoken name): a message, the text of a post, or the answer to the open post.
    private var fieldPrompt: String {
        switch mode {
        case .messages: String(localized: "Message")
        case .posts: String(localized: "Texte du post")
        case .post: String(localized: "Répondre")
        }
    }

    /// The title line of a post being written shows once the user is in the composer or has written something.
    private var showsTitleField: Bool {
        mode == .posts
            && ChatPostDraft.showsTitle(
                inside: focused || titleFocused, title: postTitle, text: draft, hasFiles: !files.isEmpty)
    }

    /// The microphone takes the send button's place while nothing is written, when the server knows voice notes (v2.2).
    private var showsMic: Bool {
        mode == .messages && chat.features.voiceNotes && editing == nil && files.isEmpty
            && draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// In the bot channel, what the first word of the field could become: the commands of the bots.
    private var botSuggestions: [ChatBotSuggestion] {
        guard conversation?.isBotChannel == true, editing == nil else { return [] }
        return ChatBotRules.suggestions(for: draft, bots: chat.bots)
    }

    private var botStrip: some View {
        VStack(spacing: 0) {
            ForEach(botSuggestions) { suggestion in
                Button {
                    draft = suggestion.insertion
                    focused = true
                } label: {
                    HStack(spacing: 8) {
                        Text(suggestion.title).plimailFont(14, weight: .semibold).foregroundStyle(Color.ink).lineLimit(1)
                        Text(suggestion.command.description).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                        Spacer(minLength: 0)
                        Text(suggestion.bot.name).plimailFont(11).foregroundStyle(Color.ink3).lineLimit(1)
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(suggestion.title), \(suggestion.command.description)")
                .accessibilityIdentifier("botCommand-\(suggestion.token)")
            }
        }
        .background(Color.surface)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("botCommands")
    }

    private func openRecorder() {
        // The microphone is the call's while it lasts.
        if CallCenter.shared.isActive {
            store.show(String(localized: "Quittez le salon vocal pour enregistrer une note."), isError: true)
            return
        }
        VoicePlayback.shared.stop()
        focused = false
        let model = VoiceRecorderModel(engine: VoiceEngines.make())
        recorder = model
        Task { await model.begin() }
    }

    private func sendVoice(_ recording: VoiceRecorderModel) async {
        guard let take = recording.take, recording.phase == .review else { return }
        recording.sending(true)
        recording.sendError = nil
        let original = replying?.id
        do {
            try await chat.sendVoice(take, in: conversationId, replyTo: replyToId)
            VoicePlayback.shared.drop("draft")
            try? FileManager.default.removeItem(at: take.url)
            recorder = nil
            await answered(original)
        } catch {
            // The take stays: nothing recorded is lost on a failed send.
            recording.sending(false)
            // The message answered is gone: the next try sends the note as an ordinary message.
            if (error as? ChatAPIError)?.code == "chat_reply_to_invalid" { replying = nil }
            if error as? ChatSendError == .voiceTooLarge {
                recording.sendError = String(localized: "La note dépasse 8 Mio : elle ne peut pas être envoyée.")
            } else {
                recording.sendError = model.failure(error) ?? String(localized: "La note vocale n'a pas pu être envoyée.")
            }
        }
    }

    /// Who edits what (`ChatPostEdit.mayEdit`, the contract's rule): the author, and in a posts channel every member for a
    /// post, the administrators for a reply. Before the profile is read, only the author.
    private func mayEdit(_ message: ChatMessage) -> Bool {
        ChatPostEdit.mayEdit(message, viewer: editViewer, inPostsChannel: conversation?.isPostsTeam == true)
    }

    private func mayEdit(_ post: ChatPostSummary) -> Bool {
        ChatPostEdit.mayEdit(post, viewer: editViewer, inPostsChannel: conversation?.isPostsTeam == true)
    }

    private var editViewer: ChatEditViewer { chat.me?.editViewer ?? ChatEditViewer(userId: chat.userId) }

    /// What deleting `message` asks, nil when the user may not (see `ChatDeleteRights`).
    private func deletePrompt(_ message: ChatMessage) -> ChatDeletePrompt? {
        guard let conversation else { return nil }
        let replies =
            mode == .post
            ? (detail?.liveReplies ?? 0)
            : (chat.threads[conversationId] ?? []).filter { $0.parentId == message.id && !$0.isDeleted }.count
        return ChatDeleteRights.prompt(
            for: message, in: conversation, userId: chat.userId, isAdmin: chat.me?.isAdmin == true,
            mineWebhooks: chat.mineWebhooks[conversationId] ?? [], loadedReplies: replies)
    }

    /// « Répondre »: the bar above the field says who is answered; the field takes the keyboard once the sheet is gone.
    private func startReplying(to message: ChatMessage) {
        if editing != nil { stopEditing() }
        replying = ChatReplyDraft(id: message.id, to: message.shownAsOriginal)
        Task {
            try? await Task.sleep(for: .milliseconds(400))
            focused = true
        }
    }

    /// A tap on the line of a reply: the original, in its place; read around its `seq` when it is not on hand.
    private func openOriginal(_ reply: ChatShownReply) async {
        guard let seq = reply.seq else { return }
        if let here = messages.first(where: { $0.seq == seq }) {
            jumpTo(here.id)
            return
        }
        guard let id = await chat.loadAround(seq, in: conversationId) else {
            store.show(String(localized: "Le message d'origine n'a pas pu être chargé."), isError: true)
            return
        }
        jumpTo(id)
    }

    private func jumpTo(_ id: String) { jump = JumpRequest(id: id, turn: (jump?.turn ?? 0) + 1) }

    /// The answer went: the bar goes (unless another message was picked meanwhile), and a thread left on an old page goes
    /// back to the newest messages, where the answer is.
    private func answered(_ original: String?) async {
        if replying?.id == original { replying = nil }
        if chat.detached.contains(conversationId) { await chat.loadThread(conversationId) }
    }

    /// The `replyTo` of what is sent without a text of its own (a voice note, a GIF).
    private var replyToId: String? {
        mode == .messages && chat.knowsReplies(in: conversationId) ? replying?.id : nil
    }

    /// What goes to the server for the answer being written: its `replyTo`, or, for a server that knows no replies, the
    /// quote in the text as before. Nothing outside an ordinary thread.
    private func replyParts(for text: String) -> (text: String, replyTo: String?) {
        guard let replying, mode == .messages else { return (text, nil) }
        if chat.knowsReplies(in: conversationId) { return (text, replying.id) }
        return (text.isEmpty ? text : ChatLegacyQuote.written(for: replying.to, text: text), nil)
    }

    /// The quote an older app wrote at the start of a text is the line above the message, not part of what is edited: it is
    /// kept as it is and put back on saving (as the web does).
    private func oldQuote(_ message: ChatMessage) -> ChatLegacyQuote? { mode == .messages ? message.legacyQuote : nil }

    private func editedText(_ message: ChatMessage) -> String { oldQuote(message)?.text ?? message.text }

    private func startEditing(_ message: ChatMessage) {
        replying = nil
        editing = message
        files = []
        draft = editedText(message)
        // The sheet is still leaving: the keyboard comes once the thread is back.
        Task {
            try? await Task.sleep(for: .milliseconds(400))
            focused = true
        }
    }

    private func stopEditing() {
        editing = nil
        draft = ""
    }

    private func remove(_ message: ChatMessage) async {
        do {
            try await chat.delete(message)
        } catch {
            fail(error)
        }
    }

    private var composer: some View {
        VStack(spacing: 0) {
            // Who is typing: kept whether someone is or not, never moves the field. Not while a post is being written.
            if mode != .posts { ChatTypingLine(conversationId: conversationId, parentId: postId) }
            if let editing {
                HStack(spacing: 8) {
                    Image(systemName: "pencil").plimailFont(14).foregroundStyle(Color.ink2)
                    VStack(alignment: .leading, spacing: 0) {
                        Text("Modifier le message").plimailFont(13, weight: .semibold).foregroundStyle(Color.ink)
                        Text(editedText(editing)).plimailFont(12).foregroundStyle(Color.ink2).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    Button { stopEditing() } label: {
                        Image(systemName: "xmark").plimailFont(14, weight: .semibold).foregroundStyle(Color.ink2)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(String(localized: "Annuler la modification"))
                    .accessibilityIdentifier("chatEditCancel")
                }
                .padding(.leading, 16)
                .padding(.trailing, 4)
                .accessibilityIdentifier("chatEditBanner")
            }
            if let replying, editing == nil, mode == .messages {
                ChatReplyBanner(draft: replying) { self.replying = nil }
            }
            if !botSuggestions.isEmpty { botStrip }
            if !files.isEmpty { draftStrip }
            if let progress {
                ProgressView(value: progress).tint(Color.info).padding(.horizontal, 12)
                    .accessibilityIdentifier("chatUploadProgress")
            }
            if let recorder {
                VoiceComposerBar(model: recorder, send: { Task { await sendVoice(recorder) } }, close: { self.recorder = nil })
            } else {
            if showsTitleField {
                TextField(
                    "", text: $postTitle, prompt: Text(ChatPostWords.titleField).foregroundStyle(Color.ink2))
                    .plimailFont(16, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .focused($titleFocused)
                    .submitLabel(.next)
                    .onSubmit { focused = true }
                    .onChange(of: postTitle) { _, value in
                        if value.count > ChatPostDraft.titleLimit { postTitle = String(value.prefix(ChatPostDraft.titleLimit)) }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.surface2, in: RoundedRectangle(cornerRadius: 22))
                    .padding(.horizontal, 8)
                    .padding(.top, 8)
                    .accessibilityLabel(ChatPostWords.titleField)
                    .accessibilityIdentifier("postTitleField")
            }
            HStack(alignment: .bottom, spacing: 6) {
                if editing == nil { attachMenu }
                if chat.features.gifs, editing == nil, mode == .messages {
                    Button { pickingGif = true } label: {
                        Text("GIF")
                            .font(.system(size: 12, weight: .bold))
                            .foregroundStyle(Color.inkSoft)
                            .frame(width: 34, height: 24)
                            .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.inkSoft, lineWidth: 1.5))
                            .frame(width: 40, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("GIF")
                    .accessibilityIdentifier("chatGifButton")
                }
                TextField("", text: $draft, prompt: Text(fieldPrompt).foregroundStyle(Color.ink2), axis: .vertical)
                    .plimailFont(16)
                    .foregroundStyle(Color.ink)
                    .lineLimit(1...5)
                    .focused($focused)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.surface2, in: RoundedRectangle(cornerRadius: 22))
                    .accessibilityLabel(fieldPrompt)
                    .onChange(of: draft) { old, new in
                        store.activity.interact()
                        if ChatTyping.isSignal(
                            old: old, new: new, focused: focused, editing: editing != nil, newPost: mode == .posts,
                            bots: chat.bots)
                        {
                            chat.sayTyping(conversationId: conversationId, parentId: postId)
                        }
                    }
                    .accessibilityIdentifier("chatField")
                if showsMic {
                    Button { openRecorder() } label: {
                        Image(systemName: "mic")
                            .font(.system(size: 19, weight: .medium))
                            .foregroundStyle(Color.onPrimary)
                            .frame(width: 44, height: 44)
                            .background(Color.primaryFill, in: Circle())
                    }
                    .accessibilityLabel(String(localized: "Enregistrer une note vocale"))
                    .accessibilityIdentifier("chatMicButton")
                } else {
                    Button {
                        Task { await send() }
                    } label: {
                        if showsTitleField {
                            Text(ChatPostWords.publish)
                                .plimailFont(15, weight: .semibold)
                                .foregroundStyle(Color.onPrimary)
                                .padding(.horizontal, 16)
                                .frame(minWidth: 44, minHeight: 44)
                                .background(Color.primaryFill.opacity(canSend ? 1 : 0.35), in: Capsule())
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 18, weight: .semibold))
                                .foregroundStyle(Color.onPrimary)
                                .frame(width: 44, height: 44)
                                .background(Color.primaryFill.opacity(canSend ? 1 : 0.35), in: Circle())
                        }
                    }
                    .disabled(!canSend)
                    .accessibilityLabel(showsTitleField ? ChatPostWords.publish : String(localized: "Envoyer"))
                    .accessibilityIdentifier(showsTitleField ? "postPublishButton" : "chatSendButton")
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 8)
            }
        }
        .background(Color.canvas)
        .overlay(alignment: .top) { RowDivider() }
    }

    /// The paperclip: a photo from the library, a photo taken now, a file.
    private var attachMenu: some View {
        ThemedMenu(actions: {
            var list = [
                MenuAction(title: String(localized: "Photothèque"), symbol: "photo", identifier: "attachPhoto") {
                    pickingPhoto = true
                }
            ]
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                list.append(
                    MenuAction(title: String(localized: "Appareil photo"), symbol: "camera", identifier: "attachCamera") {
                        takingPhoto = true
                    })
            }
            list.append(
                MenuAction(title: String(localized: "Fichier"), symbol: "doc", identifier: "attachFile") {
                    pickingFile = true
                })
            // The photo library is another process, which a UI test cannot drive: it brings a generated picture instead.
            if ProcessInfo.processInfo.arguments.contains("-chatSampleImage") {
                list.append(
                    MenuAction(title: String(localized: "Image d'essai"), symbol: "photo.badge.plus", identifier: "attachSampleImage") {
                        attach(ChatDraftFile.image(Self.sampleImage(), filename: "essai.png", contentType: "image/png"))
                    })
            }
            return list
        }) {
            Image(systemName: "paperclip").plimailFont(20)
                .foregroundStyle(Color.inkSoft)
                .frame(width: 40, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(String(localized: "Joindre"))
        .accessibilityIdentifier("chatAttachButton")
    }

    /// The files waiting to go: a thumbnail for a picture, a card for another file, each with its remove button.
    private var draftStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(files) { file in
                    ZStack(alignment: .topTrailing) {
                        Group {
                            if let thumbnail = file.thumbnail {
                                Image(uiImage: thumbnail).resizable().scaledToFill()
                            } else {
                                VStack(spacing: 4) {
                                    Image(systemName: "doc").plimailFont(22).foregroundStyle(Color.ink2)
                                    Text(file.filename).plimailFont(11).foregroundStyle(Color.ink).lineLimit(2)
                                        .multilineTextAlignment(.center)
                                }
                                .padding(6)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                                .background(Color.surface2)
                            }
                        }
                        .frame(width: 72, height: 72)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                        .accessibilityLabel(file.filename)
                        .accessibilityIdentifier("draft-\(file.filename)")
                        Button {
                            files.removeAll { $0.id == file.id }
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 20))
                                .foregroundStyle(Color.ink, Color.canvas)
                                .frame(width: 44, height: 44, alignment: .topTrailing)
                                .contentShape(Rectangle())
                        }
                        .offset(x: 14, y: -14)
                        .accessibilityLabel(String(localized: "Retirer \(file.filename)"))
                        .accessibilityIdentifier("draftRemove-\(file.filename)")
                    }
                    .padding(.top, 8)
                    .padding(.trailing, 6)
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 6)
        }
    }

    private static func sampleImage() -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 640, height: 400))
        return renderer.pngData { context in
            let colors = [UIColor.systemTeal.cgColor, UIColor.systemIndigo.cgColor]
            let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 1])!
            context.cgContext.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: 640, y: 400), options: [])
            UIColor.white.withAlphaComponent(0.85).setFill()
            UIBezierPath(ovalIn: CGRect(x: 420, y: 60, width: 120, height: 120)).fill()
        }
    }

    private func attach(_ file: ChatDraftFile?) {
        guard let file else {
            store.show(String(localized: "Impossible d'ajouter ce fichier."), isError: true)
            return
        }
        guard files.count < 10 else {
            store.show(String(localized: "Dix fichiers au plus par message."), isError: true)
            return
        }
        files.append(file)
    }

    private func addPhotos(_ items: [PhotosPickerItem]) async {
        guard !items.isEmpty else { return }
        var missed = 0
        for item in items {
            guard let data = try? await item.loadTransferable(type: Data.self) else {
                missed += 1
                continue
            }
            let type = item.supportedContentTypes.first
            let name = "Photo-\(files.count + 1).\(type?.preferredFilenameExtension ?? "jpg")"
            attach(ChatDraftFile.image(data, filename: name, contentType: type?.preferredMIMEType))
        }
        if missed > 0 { store.show(String(localized: "Une photo n'a pas pu être ajoutée."), isError: true) }
        photoItems = []
    }

    private func addFiles(_ urls: [URL]) {
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            // Before it is read: a film of a few gigabytes would take all the memory iOS leaves the app.
            guard PickedFile.bytes(of: url) <= ChatDraftFile.maxBytes else {
                store.show(String(localized: "« \(url.lastPathComponent) » est trop volumineux : 25 Mo au plus par fichier."), isError: true)
                continue
            }
            guard let data = try? Data(contentsOf: url) else {
                store.show(String(localized: "Impossible de lire \(url.lastPathComponent)."), isError: true)
                continue
            }
            let type = UTType(filenameExtension: url.pathExtension)
            if let type, type.conforms(to: .image),
                let image = ChatDraftFile.image(data, filename: url.lastPathComponent, contentType: type.preferredMIMEType)
            {
                attach(image)
            } else {
                attach(
                    ChatDraftFile(
                        filename: url.lastPathComponent, contentType: type?.preferredMIMEType ?? "application/octet-stream",
                        data: data, thumbnail: nil))
            }
        }
    }

    private func send(skippingBotCheck: Bool = false) async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if let editing {
            sending = true
            defer { sending = false }
            do {
                try await chat.edit(editing, to: text.isEmpty ? text : (oldQuote(editing)?.prefix ?? "") + text)
                stopEditing()
            } catch {
                // The text stays in the field: nothing typed is lost on a refusal.
                fail(error)
            }
            return
        }
        if mode == .posts {
            await publish(text)
            return
        }
        guard !text.isEmpty || !files.isEmpty else { return }
        // A known command of a bot, typed where no bot reads: asked before it goes, the text stays in the field.
        if !skippingBotCheck, let match = chat.misplacedCommand(text, in: conversationId) {
            misplacedText = text
            misplaced = match
            return
        }
        sending = true
        progress = files.isEmpty ? nil : 0
        defer {
            sending = false
            progress = nil
        }
        let parts = replyParts(for: text)
        let original = replying?.id
        do {
            try await chat.send(
                parts.text, files: files, in: conversationId, parentId: postId, replyTo: parts.replyTo,
                progress: { share in Task { @MainActor in progress = share } })
            draft = ""
            files = []
            await answered(original)
        } catch {
            // The text and the files stay: nothing is lost on a failed send.
            fail(error)
        }
    }

    /// « Publier »: a title and a text (or files) are asked for, then the post is sent and opens.
    private func publish(_ text: String) async {
        if let problem = ChatPostDraft.problem(title: postTitle, text: text, hasFiles: !files.isEmpty) {
            store.show(problem, isError: true)
            return
        }
        sending = true
        progress = files.isEmpty ? nil : 0
        defer {
            sending = false
            progress = nil
        }
        do {
            let sent = try await chat.send(
                text, files: files, in: conversationId, title: ChatPostDraft.sent(title: postTitle),
                progress: { share in Task { @MainActor in progress = share } })
            draft = ""
            postTitle = ""
            files = []
            focused = false
            titleFocused = false
            if let sent {
                postOpened = true
                postPublished = true
                openPost(sent.id)
            }
        } catch {
            // The title, the text and the files stay: nothing is lost on a failed publish.
            fail(error)
        }
    }

    private func sendGif(_ gif: ChatGif) async {
        let original = replying?.id
        do {
            try await chat.send(gif.url, in: conversationId, replyTo: replyToId)
            await answered(original)
        } catch {
            fail(error)
        }
    }

    private func react(_ emoji: String, on message: ChatMessage) async {
        // The thread's copy is the one the latest reactions are on.
        let held = detail.map { [$0.post] + $0.replies } ?? []
        let current = held.first { $0.id == message.id } ?? messages.first { $0.id == message.id } ?? message
        do {
            try await chat.toggleReaction(emoji, on: current)
        } catch {
            fail(error)
        }
    }

    private func fail(_ error: any Error) {
        // The message answered is gone: the answer goes as an ordinary message, and the text is kept.
        if (error as? ChatAPIError)?.code == "chat_reply_to_invalid" { replying = nil }
        if let error = error as? ChatSendError, case .tooLarge(let name, let limit) = error {
            let size = ByteCountFormatter.string(fromByteCount: Int64(limit), countStyle: .file)
            store.show(String(localized: "\(name) dépasse \(size)."), isError: true)
        } else if let message = model.failure(error) {
            store.show(message, isError: true)
        }
    }

    /// A picture or a file is looked at: the keyboard does not come back with the thread.
    private func view(path: String, title: String) {
        closeKeyboard()
        viewing = ViewedImage(path: path, title: title)
    }

    private func closeKeyboard() {
        focused = false
        titleFocused = false
    }

    /// A file of a message, downloaded to the temporary folder and shown in QuickLook, as the mail's attachments are.
    private func open(_ attachment: ChatAttachment) async {
        do {
            let data = try await ChatMedia.shared.data(attachment.url)
            let url = try AttachmentFile.writeChatFile(
                data, named: attachment.filename, id: attachment.id, in: FileManager.default.temporaryDirectory)
            closeKeyboard()
            shownCopy = url
            openedFile = OpenedFile(url: url)
        } catch {
            if let message = model.failure(error) {
                store.show(message, isError: true)
            } else if !(error is CancellationError) {
                store.show(String(localized: "Impossible d'ouvrir le fichier."), isError: true)
            }
        }
    }
}

private struct DayLabel: View {
    let date: Date

    var body: some View {
        Text(label)
            .plimailFont(12, weight: .medium)
            .foregroundStyle(Color.ink3)
            .frame(maxWidth: .infinity)
            .padding(.top, 16)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private var label: String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return String(localized: "Aujourd'hui") }
        if calendar.isDateInYesterday(date) { return String(localized: "Hier") }
        return date.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst
    }
}

/// The small mark that says a message, or a tile of a room, is a bot's.
struct BotBadge: View {
    var body: some View {
        Text("Bot")
            .plimailFont(10, weight: .semibold)
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(Color.lineStrong, in: RoundedRectangle(cornerRadius: 4))
            .accessibilityIdentifier("botBadge")
    }
}

/// The mark after the name a webhook writes under: its maker chose it, and it may be a colleague's.
struct WebhookBadge: View {
    var body: some View {
        Text("Webhook")
            .plimailFont(10, weight: .semibold)
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(Color.lineStrong, in: RoundedRectangle(cornerRadius: 4))
            .fixedSize()
            .accessibilityIdentifier("webhookBadge")
    }
}

private struct BubbleRow: View {
    let row: ChatRow
    let showsName: Bool
    /// What it answers (a reply, or an old quote written in the text), and what a tap on that line does.
    var reply: ChatShownReply?
    var openReply: (ChatShownReply) -> Void = { _ in }
    let openImage: (String, String) -> Void
    let openFile: (ChatAttachment) -> Void
    let voiceTranscription: Bool
    let summarize: (ChatAttachment) async throws -> Void
    let react: (String) -> Void
    let showActions: () -> Void
    let showNames: (ChatReaction) -> Void
    /// The text is Markdown (the post and the replies of a posts channel); an ordinary thread stays plain text.
    var markdown = false
    /// Set for the author of the message: a card can be taken off.
    var removePreview: ((ChatLinkPreview) -> Void)?
    @Environment(\.timeFormat) private var timeFormat

    /// What is drawn: the text of an old quote is shown by the line above it, not again in the bubble (Markdown screens
    /// show the text as it is: there `>` is a quote).
    private var message: ChatMessage { markdown ? row.message : ChatReplies.shownText(of: row.message) }

    var body: some View {
        VStack(alignment: row.isMine ? .trailing : .leading, spacing: 2) {
            if row.showsAuthor && showsName {
                HStack(spacing: 6) {
                    Text(message.authorName)
                        .plimailFont(12, weight: .medium)
                        .foregroundStyle(Color.ink2)
                    if message.isBot { BotBadge() }
                    if message.isWebhook { WebhookBadge() }
                }
                .padding(.horizontal, 6)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("chatAuthor-\(message.authorName)")
            }
            VStack(alignment: row.isMine ? .trailing : .leading, spacing: 4) {
                if let reply, !markdown, !message.isDeleted {
                    ChatReplyLine(reply: reply, isMine: row.isMine, open: openReply)
                }
                if message.isDeleted { deletedBubble }
                ForEach(message.attachments) { attachment in
                    if let voice = attachment.voice {
                        VoiceNoteView(
                            attachment: attachment, voice: voice, isMine: row.isMine, author: row.isMine ? String(localized: "vous") : message.authorName,
                            transcriptionOn: voiceTranscription,
                            load: { try await ChatMedia.shared.data(attachment.url) },
                            summarize: { try await summarize(attachment) })
                    } else if attachment.isMissing {
                        MissingFileCard(attachment: attachment)
                    } else if attachment.isImage {
                        imageTile(attachment)
                    } else {
                        fileCard(attachment)
                    }
                }
                ForEach(Array(message.gifs.enumerated()), id: \.offset) { _, gif in gifTile(gif) }
                if hasBubble || !previews.isEmpty { bubble }
            }
            // A long press opens the reactions; a tap on a picture or a file is the child's own.
            .onLongPressGesture(minimumDuration: 0.4) {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                showActions()
            }
            .accessibilityAction(named: Text("Réagir")) { showActions() }
            if !message.reactions.isEmpty { reactions }
            if row.showsTime {
                Text(timeFormat.time(message.createdAt))
                    .plimailFont(11)
                    .foregroundStyle(Color.ink3)
                    .padding(.horizontal, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: row.isMine ? .trailing : .leading)
        .padding(.top, row.startsGroup ? 10 : 2)
        .accessibilityElement(children: .contain)
    }

    /// The cards of its links: they come after the message, by an `edit` event that leaves `editedAt` alone.
    private var previews: [ChatLinkPreview] { message.isDeleted ? [] : message.previews }

    private var hasBubble: Bool { !message.isDeleted && (message.card != nil || !message.shownText.isEmpty) }

    /// « Message supprimé »: the message keeps its place, with neither text nor files.
    private var deletedBubble: some View {
        Text("Message supprimé")
            .plimailFont(15)
            .italic()
            .foregroundStyle(Color.ink3)
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.line, lineWidth: 1))
            .accessibilityIdentifier("chatDeleted")
    }

    private func size(of attachment: ChatAttachment) -> CGSize {
        let width: CGFloat = 240
        return CGSize(width: width, height: min(300, max(80, width / attachment.aspect)))
    }

    private func imageTile(_ attachment: ChatAttachment) -> some View {
        let box = size(of: attachment)
        return Button { openImage(attachment.url, attachment.filename) } label: {
            ChatImage(path: attachment.url, animated: attachment.isGIF)
                .frame(width: box.width, height: box.height)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Color.line, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(attachment.filename)
        .accessibilityAddTraits(.isImage)
        .accessibilityIdentifier("chatImage-\(attachment.filename)")
    }

    private func gifTile(_ gif: ChatGifLink) -> some View {
        Button { openImage(gif.src, "GIF") } label: {
            ChatImage(path: gif.src, contentMode: .fit, animated: true)
                .frame(width: 220, height: 165)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("GIF")
        .accessibilityIdentifier("chatGif")
    }

    private func fileCard(_ attachment: ChatAttachment) -> some View {
        Button { openFile(attachment) } label: {
            HStack(spacing: 12) {
                Image(systemName: Self.symbol(for: attachment))
                    .plimailFont(20)
                    .foregroundStyle(Color.ink2)
                    .frame(width: 40, height: 40)
                    .background(Color.canvas, in: RoundedRectangle(cornerRadius: 10))
                VStack(alignment: .leading, spacing: 1) {
                    Text(attachment.filename).plimailFont(15, weight: .medium).foregroundStyle(Color.ink).lineLimit(1)
                    Text(ByteCountFormatter.string(fromByteCount: Int64(attachment.size), countStyle: .file))
                        .plimailFont(12).foregroundStyle(Color.ink2)
                }
                Spacer(minLength: 0)
            }
            .padding(10)
            .frame(width: 260)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(attachment.filename)
        .accessibilityIdentifier("chatFile-\(attachment.filename)")
    }

    private static func symbol(for attachment: ChatAttachment) -> String {
        let type = attachment.contentType
        if type == "application/pdf" { return "doc.richtext" }
        if type.hasPrefix("audio/") { return "waveform" }
        if type.hasPrefix("video/") { return "film" }
        if type.contains("zip") || type.contains("compressed") { return "doc.zipper" }
        return "doc"
    }

    private var reactions: some View {
        ChatFlow(spacing: 4) {
            ForEach(message.reactions, id: \.emoji) { reaction in
                Button { react(reaction.emoji) } label: {
                    HStack(spacing: 4) {
                        Text(reaction.emoji).font(.system(size: 14))
                        Text("\(reaction.count)").plimailFont(13, weight: .medium)
                            .foregroundStyle(reaction.me ? Color.ink : Color.ink2)
                    }
                    .padding(.horizontal, 8)
                    .frame(minHeight: 28)
                    .background(reaction.me ? Color.selected : Color.surface2, in: Capsule())
                    .overlay(Capsule().stroke(reaction.me ? Color.ink2 : Color.clear, lineWidth: 1))
                    .frame(minHeight: 32)
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                // Who put it: a long press on the chip (a tap adds or removes the user's own).
                .simultaneousGesture(
                    LongPressGesture(minimumDuration: 0.4).onEnded { _ in
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                        showNames(reaction)
                    }
                )
                .accessibilityAction(named: Text("Voir qui a réagi")) { showNames(reaction) }
                .accessibilityLabel("\(reaction.emoji) \(reaction.count)")
                .accessibilityValue(reaction.me ? String(localized: "Vous avez réagi") : "")
                .accessibilityIdentifier("reaction-\(reaction.emoji)")
            }
        }
        .frame(maxWidth: 300, alignment: row.isMine ? .trailing : .leading)
        .padding(.horizontal, 2)
    }

    /// The text, and under it the cards of its links: one block, of one width once there is a card.
    private var bubble: some View {
        let wide: CGFloat? = previews.isEmpty ? nil : .infinity
        return VStack(alignment: .leading, spacing: 0) {
            if hasBubble {
                bubbleText
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .frame(maxWidth: wide, alignment: .leading)
            }
            ForEach(previews) { preview in
                LinkPreviewCard(
                    preview: preview, isMine: row.isMine, remove: removePreview.map { remove in { remove(preview) } })
            }
        }
        .foregroundStyle(row.isMine ? Color.onPrimary : Color.ink)
        .background(row.isMine ? Color.primaryFill : Color.surface2)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .frame(maxWidth: 300, alignment: row.isMine ? .trailing : .leading)
        .frame(maxWidth: .infinity, alignment: row.isMine ? .trailing : .leading)
        // No `textSelection`: it would take the long press that opens the reactions ("Copier le texte" is there).
    }

    private var bubbleText: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let card = message.card {
                if let title = card.title { Text(title).plimailFont(15, weight: .semibold) }
                ForEach(Array(card.fields.enumerated()), id: \.offset) { _, field in
                    Text("\(field.label) : \(field.value)").plimailFont(14)
                }
            }
            if !message.shownText.isEmpty {
                if markdown, message.parentId == nil || EmojiOnlySize.of(message.shownText) == nil {
                    PostMarkdownView(text: message.shownText).tint(row.isMine ? Color.onPrimary : Color.info)
                } else {
                    ChatMessageText(message: message)
                }
            }
            if message.isEdited {
                Text(message.editedLabel).plimailFont(11)
                    .foregroundStyle(row.isMine ? Color.onPrimary.opacity(0.7) : Color.ink3)
                    .accessibilityIdentifier("chatEdited")
            }
        }
    }
}

/// Chips that wrap onto the next line: the reactions of a message, the people chosen for a group.
struct ChatFlow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width ?? .infinity, subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let placed = arrange(width: bounds.width, subviews)
        for (index, frame) in placed.frames.enumerated() {
            subviews[index].place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: .unspecified)
        }
    }

    private func arrange(width: CGFloat, _ subviews: Subviews) -> (frames: [CGRect], size: CGSize) {
        var frames: [CGRect] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return (frames, CGSize(width: widest, height: y + rowHeight))
    }
}

// MARK: New direct message

/// The people of the organisation: one is chosen, its direct message opens.
struct ChatNewDirectSheet: View {
    let opened: (ChatConversation) -> Void
    @Environment(MailStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var loaded = false
    @State private var opening: String?

    private var chat: ChatStore { store.chat }

    var body: some View {
        let people = chat.others.filter {
            query.isEmpty || $0.name.localizedStandardContains(query) || $0.username.localizedStandardContains(query)
        }
        VStack(spacing: 0) {
            HStack {
                Text("Nouveau message").plimailFont(18, weight: .semibold).foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Annuler") { dismiss() }
                    .plimailFont(15)
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("chatNewCancel")
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            SearchField(text: $query, prompt: String(localized: "Rechercher une personne"), identifier: "chatPeopleSearch")
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            List {
                ForEach(people) { person in
                    Button { Task { await open(person) } } label: {
                        HStack(spacing: 12) {
                            ChatPerson(initial: person.initial, userId: person.id, fallbackOnline: person.online)
                            VStack(alignment: .leading, spacing: 0) {
                                Text(person.name).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1)
                                if person.name != person.username {
                                    Text(person.username).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                                }
                            }
                            Spacer()
                            if opening == person.id { ProgressView().tint(Color.ink2) }
                        }
                        .padding(.horizontal, 20)
                        .frame(minHeight: 60)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("person-\(person.username)")
                    .listRowStyle()
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .overlay {
                if loaded, people.isEmpty {
                    EmptyState(
                        text: query.isEmpty
                            ? String(localized: "Personne d'autre dans l'organisation.") : String(localized: "Aucun résultat."),
                        symbol: "person.2")
                } else if !loaded {
                    ProgressView().tint(Color.ink2)
                }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationDetents([.medium, .large])
        .task {
            await chat.loadMembers()
            loaded = true
        }
    }

    private func open(_ person: ChatMember) async {
        guard opening == nil else { return }
        opening = person.id
        defer { opening = nil }
        do {
            opened(try await chat.openDirect(with: person))
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }
}
