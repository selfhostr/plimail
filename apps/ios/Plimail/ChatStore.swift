import Foundation
import Observation
import PlimailKit
import UIKit

/// A file chosen for a message and not sent yet: its bytes, its type and, for an image, the thumbnail of the preview.
struct ChatDraftFile: Identifiable {
    let id = UUID()
    var filename: String
    var contentType: String
    var data: Data
    var thumbnail: UIImage?

    /// What the server takes for one file.
    static let maxBytes = 25 << 20

    var isImage: Bool { contentType.hasPrefix("image/") }

    /// An image the server shows in the thread (PNG, JPEG, GIF, WebP) goes as it is, with its own bytes (a GIF stays
    /// animated); any other image (HEIC from the camera roll) becomes a JPEG, as the server would keep it as a file.
    static func image(_ data: Data, filename: String, contentType: String?) -> ChatDraftFile? {
        guard let picture = UIImage(data: data) else { return nil }
        let known = ["image/png", "image/jpeg", "image/gif", "image/webp"]
        if let contentType, known.contains(contentType) {
            return ChatDraftFile(filename: filename, contentType: contentType, data: data, thumbnail: picture.preparingThumbnail(of: CGSize(width: 160, height: 160)))
        }
        guard let jpeg = picture.jpegData(compressionQuality: 0.85) else { return nil }
        let name = (filename as NSString).deletingPathExtension + ".jpg"
        return ChatDraftFile(filename: name, contentType: "image/jpeg", data: jpeg, thumbnail: picture.preparingThumbnail(of: CGSize(width: 160, height: 160)))
    }
}

/// What the Messagerie tab shows and keeps: the organisation, the conversations with their last message, the
/// threads read so far. The server's live `chat` frames (MailStore.followServer) update it; it reads again when the
/// app comes back to the front and on a pull.
@MainActor @Observable
final class ChatStore {
    enum Phase: Equatable {
        case idle, loading, ready
        /// The user is in no organisation: the chat is closed to them.
        case noOrganisation
        case failed
    }

    private(set) var phase = Phase.idle
    private(set) var me: ChatMe?
    private(set) var conversations: [ChatConversation] = []
    private(set) var threads: [String: [ChatMessage]] = [:]
    /// The webhooks the user made, by conversation: who may delete a webhook's message (read only where one can show).
    private(set) var mineWebhooks: [String: Set<String>] = [:]
    private(set) var hasOlder: [String: Bool] = [:]
    /// The threads that show a page read around an old message (a tap on the original of a reply) and not the newest
    /// messages: what arrives live is not added to them but held, until `loadThread` reads the newest page again.
    private(set) var detached: Set<String> = []
    @ObservationIgnored private var heldBack: [String: [ChatMessage]] = [:]

    /// How far a posts screen is: reading, there, or failed (the screen offers a retry when nothing is shown).
    enum PostsLoad: Equatable { case loading, ready, failed }
    /// The posts of each posts channel, newest activity first, and whether older ones can be read.
    private(set) var postLists: [String: [ChatPostSummary]] = [:]
    private(set) var postsHasMore: [String: Bool] = [:]
    /// Goes up each time a tapped notification opens a conversation: a posts channel already open then shows its newest post.
    var notified = 0
    private(set) var postsLoad: [String: PostsLoad] = [:]
    /// The posts opened on this phone, by post id: the post and its replies.
    private(set) var postDetails: [String: ChatPostDetail] = [:]
    private(set) var postLoad: [String: PostsLoad] = [:]
    /// Reads under way, and the ones asked for meanwhile: a burst of live events costs one more read, not one each.
    private var reading: Set<String> = []
    private var readAgain: Set<String> = []
    private(set) var members: [ChatMember] = []
    /// The order the user gave the groups and the voice rooms (the `chatOrder` preference, read only here).
    private(set) var order = ChatOrder()
    /// Where the conversations without a choice of their own notify (the `chatNotifications` preference): the menus say
    /// which choice is the default, and Réglages › Notifications changes it.
    private(set) var usualNotifications = ChatNotifications.all
    /// Whether the server has that default: false on an older one, which would say yes to a change and drop it; nil when
    /// nothing tells yet.
    private(set) var knowsUsual: Bool?
    /// The writes of the choices (places, hidden), one at a time, and how many times the choices moved here: a read of the
    /// list that started before the last move is older than what is on screen.
    private let choices = ChoiceQueue()
    @ObservationIgnored private var choiceMoves = 0
    /// For a refusal: the choices before the first of the writes under way, and the ones that did go through since.
    @ObservationIgnored private var beforeChoices: (conversations: [ChatConversation], usual: ChatNotifications)?
    @ObservationIgnored private var acceptedChoices: [@MainActor () -> Void] = []
    @ObservationIgnored private var choiceRefused = false
    /// What a member shows now, from a live `presence` frame (by user id): it is newer than the status that `members` and
    /// the conversations' peers came with, until they are read again.
    private(set) var presence: [String: ChatPresence] = [:]
    /// The user's own presence settings, once read (Réglages › Messagerie).
    private(set) var myPresence: ChatPresenceSettings?
    /// The voice rooms the user may see, by name; empty unless `features.rooms` (specs/api/chat-rooms.md).
    private(set) var rooms: [ChatRoom] = []
    /// The bots of the organisation and their commands (specs/api/chat-bots.md); empty on a server without bots.
    private(set) var bots: [ChatBot] = []
    /// The bot channel, once the server says which: where commands are typed.
    private(set) var botChannelId: String?
    /// How many times each conversation was dropped (left, deleted): an answer asked for before is not kept.
    @ObservationIgnored private var forgotten: [String: Int] = [:]
    /// A text carried to another conversation (a command sent to the bot channel instead), by conversation id.
    @ObservationIgnored private var carriedDrafts: [String: String] = [:]
    @ObservationIgnored private var readingRooms: Task<Void, Never>?
    @ObservationIgnored private var roomsDirty = false
    /// The conversation whose thread is on screen: its new messages are read at once. The server is told (it holds that
    /// conversation's push back while the app is in front) and so is the notification delegate (`OpenConversation`).
    var openId: String? {
        didSet { if openId != oldValue { tellShown() } }
    }

    /// The user really has the Messagerie tab in front of them (`ChatSight`). An open conversation behind another tab,
    /// another app or the lock screen is not one they see, and nothing of it is marked read.
    private(set) var inFront = true {
        didSet {
            guard inFront != oldValue else { return }
            tellShown()
            catchUp()
        }
    }

    /// Which threads were read since the app was last away.
    @ObservationIgnored private var freshness = ChatFreshness()

    /// What covers the chat changed. The absence is counted first: a thread from before it is read again, not marked.
    func see(_ sight: ChatSight) {
        freshness.set(appActive: sight.appActive)
        inFront = sight.inFront
    }

    /// The post open over the list of its channel: the other posts are not in view.
    @ObservationIgnored var openPost: String?

    private func tellShown() {
        let shown = inFront ? openId : nil
        OpenConversation.shared.id = shown
        activity?.set(conversationId: .some(shown))
    }

    /// What the user does with the app, for the server (set by `MailStore`, which owns the socket).
    @ObservationIgnored var activity: LiveActivity?

    /// Who is typing, from the server's `chat_typing` (ChatStore+Typing.swift).
    var typists = ChatTypists()
    @ObservationIgnored var typingThrottle = TypingThrottle()
    @ObservationIgnored var typingExpiry: Task<Void, Never>?
    @ObservationIgnored var typingClock: @MainActor () -> Date = { Date() }

    private let client: PlimailClient?
    private let isSample: Bool

    init(client: PlimailClient?, sample: Bool = false) {
        self.client = client
        isSample = sample
        // The pictures of the chat are fetched with this session; those of another account must not show.
        ChatMedia.shared.use(sample ? nil : client)
        if sample { seedSample() }
    }

    /// The tab's badge: the conversations' own count once they are read, `chat.me`'s `unreadTotal` before.
    var totalUnread: Int {
        // The bot channel is quiet: it counts only when someone mentions the user there.
        phase == .ready ? conversations.reduce(0) { $0 + Self.counted($1) } : (me?.unreadTotal ?? 0)
    }

    /// The tab's number when it is known (nil before `chat.me` or the list was read): what the app icon adds to the mail.
    var knownUnread: Int? { phase == .ready ? totalUnread : me?.unreadTotal }

    /// What a conversation adds to the badge.
    static func counted(_ conversation: ChatConversation) -> Int {
        // A muted or hidden conversation counts nothing (ChatConversation.badgeCount), as the web counts.
        conversation.badgeCount
    }

    var features: ChatFeatures { me?.features ?? ChatFeatures() }

    /// Any member of an organisation may create a group (and manages the ones they made), unless the server says
    /// `createChannels: false` (an external user).
    var canCreateGroups: Bool { me?.org != nil && me?.createChannels != false }

    /// Whether the user may rename a group, change its people or delete it: its creator, or an organisation admin.
    func canManage(_ conversation: ChatConversation) -> Bool {
        guard let me else { return false }
        return conversation.canBeManaged(by: me.userId, isAdmin: me.isAdmin)
    }

    var userId: String? { me?.userId }

    func conversation(_ id: String) -> ChatConversation? { conversations.first { $0.id == id } }

    // MARK: Reading

    /// The organisation and the conversations. A failure keeps what is shown and says so only when nothing is.
    func refresh() async {
        guard let client, !isSample else { return }
        if phase == .idle { phase = .loading }
        let moves = choiceMoves
        do {
            let me = try await client.chatMe()
            self.me = me
            guard me.org != nil else {
                conversations = []
                phase = .noOrganisation
                return
            }
            let list = try await client.chatConversations()
            // A choice moved meanwhile: this list may not have it, and the change ends with a read of its own.
            if phase != .ready || moves == choiceMoves {
                // Left or deleted on another device: nothing of it stays here.
                let gone = Set(conversations.map(\.id)).subtracting(list.map(\.id))
                for id in gone { forget(id) }
                if !gone.isEmpty { Task { await ShareInbox.shared.feed() } }
                conversations = Self.sorted(list)
            }
            phase = .ready
            // With the list, not after it: which conversations differ from the default depends on both.
            await loadOrder()
            // The thread of a tapped notification can be there before this first list: what is on screen is read.
            catchUp()
            // The members carry the photo, the status and the job title: one read, not `profiles` and `presence` too.
            await loadMembers()
            await refreshRooms()
            await refreshBots()
        } catch is CancellationError {
            return
        } catch {
            if phase != .ready { phase = .failed }
        }
    }

    /// The conversation list sorted by its last message, newest first; an empty one by name.
    private static func sorted(_ list: [ChatConversation]) -> [ChatConversation] {
        list.sorted {
            switch ($0.lastMessageAt, $1.lastMessageAt) {
            case (let a?, let b?): a > b
            case (_?, nil): true
            case (nil, _?): false
            default: $0.name.localizedStandardCompare($1.name) == .orderedAscending
            }
        }
    }

    // MARK: Bots

    /// The bot channel, from the list the server sent.
    var botChannel: ChatConversation? {
        if let id = botChannelId, let found = conversation(id) { return found }
        return conversations.first { $0.isBotChannel }
    }

    /// Reads the bots and their commands. A server without bots, or a failure, keeps what is shown.
    func refreshBots() async {
        guard let client, !isSample, me?.org != nil else { return }
        guard let list = try? await client.chatBots() else { return }
        bots = list.bots
        botChannelId = list.channelId
    }

    /// The command a text starts with, when it is typed in a conversation that is not the bot channel: the text is not
    /// sent there without asking (the bots read the bot channel only).
    func misplacedCommand(_ text: String, in id: String) -> ChatBotMatch? {
        guard let channel = botChannel, channel.id != id, conversation(id) != nil else { return nil }
        return ChatBotRules.command(in: text, bots: bots)
    }

    /// Keeps `text` for the next time `id` opens, so that it is there in the field.
    func carryDraft(_ text: String, to id: String) { carriedDrafts[id] = text }

    func takeCarriedDraft(for id: String) -> String? { carriedDrafts.removeValue(forKey: id) }

    // MARK: Voice rooms

    /// Whether the server offers voice rooms: without it the chat looks as it always did.
    var roomsEnabled: Bool { me?.org != nil && features.rooms }

    func room(_ id: String?) -> ChatRoom? {
        guard let id else { return nil }
        return rooms.first { $0.id == id }
    }

    /// Reads the rooms again. A failure keeps what is shown. Reads that come while one is on its way make one more read
    /// after it, so that the last change is never missed.
    func refreshRooms() async {
        guard let client, !isSample else { return }
        guard roomsEnabled else {
            rooms = []
            return
        }
        if let running = readingRooms {
            roomsDirty = true
            await running.value
            return
        }
        let task = Task { [weak self] in
            guard let self else { return }
            repeat {
                self.roomsDirty = false
                if let list = try? await client.chatRooms() { self.rooms = ChatRoom.sorted(list) }
            } while self.roomsDirty && !Task.isCancelled
            self.readingRooms = nil
        }
        readingRooms = task
        await task.value
    }

    /// A room with `access`, `limit` and (for a `members` or `hidden` room) its `memberIds`; the creator is always a
    /// member of it, the server adds them.
    func createRoom(name: String, access: ChatRoomAccess, memberIds: [String], limit: Int?) async throws -> ChatRoom {
        guard let client else { throw ChatAPIError(status: 404, code: "chat_rooms_unavailable") }
        let room = try await client.chatCreateRoom(
            name: name, access: access, memberIds: access == .org ? nil : memberIds, limit: limit)
        await refreshRooms()
        return room
    }

    /// `limit` `.some(nil)` removes the limit.
    func updateRoom(
        _ id: String, name: String, access: ChatRoomAccess, memberIds: [String], limit: Int?
    ) async throws {
        guard let client else { throw ChatAPIError(status: 404, code: "chat_rooms_unavailable") }
        _ = try await client.chatUpdateRoom(
            id: id, name: name, access: access, memberIds: access == .org ? nil : memberIds, limit: .some(limit))
        await refreshRooms()
    }

    func deleteRoom(_ id: String) async throws {
        guard let client else { throw ChatAPIError(status: 404, code: "chat_rooms_unavailable") }
        try await client.chatDeleteRoom(id: id)
        rooms.removeAll { $0.id == id }
        await refreshRooms()
    }

    /// Only the count of the tab's badge (`chat.me`), for when the tab is not on screen.
    func refreshBadge() async {
        guard let client, !isSample else { return }
        guard let me = try? await client.chatMe() else { return }
        self.me = me
    }

    /// What the chat knows of a person: the member list's entry, else the peer of a direct message.
    func person(_ userId: String?) -> ChatMember? {
        guard let userId else { return nil }
        return members.first { $0.id == userId } ?? conversations.first { $0.peer?.id == userId }?.peer
    }

    /// The status a member shows: a live frame, else the one `chat.members` or the peer carries, else online or offline
    /// as `online` says.
    func status(of userId: String?, fallbackOnline: Bool = false) -> ChatPresenceStatus {
        guard let userId else { return .offline }
        if let known = presence[userId] { return known.status }
        if let status = person(userId)?.status { return status }
        return fallbackOnline ? .online : .offline
    }

    /// The path of a member's chat photo, nil without one.
    func photoPath(of userId: String?) -> String? { person(userId)?.photoUrl }

    func loadMyPresence() async {
        guard let client, !isSample else { return }
        if let settings = try? await client.chatPresenceSettings() { myPresence = settings }
    }

    /// `status` `.some(nil)`: back to automatic.
    func updatePresence(status: ChatPresenceStatus?? = nil, calendarDnd: Bool? = nil) async throws {
        guard let client else { return }
        let settings = try await client.chatUpdatePresence(status: status, calendarDnd: calendarDnd)
        myPresence = settings
        presence[settings.effective.userId] = settings.effective
    }

    func setPhoto(_ data: Data, contentType: String) async throws {
        guard let client else { return }
        let profile = try await client.chatUploadPhoto(data, contentType: contentType)
        apply(profile)
    }

    func removePhoto() async throws {
        guard let client, let id = userId else { return }
        try await client.chatDeletePhoto()
        update(member: id) { $0.photoUrl = nil }
    }

    /// What the server says of the user's profile, in the member list (and so in the headers and rows).
    private func apply(_ profile: ChatProfile) {
        update(member: profile.userId) {
            $0.photoUrl = profile.photoUrl
            $0.jobTitle = profile.jobTitle
        }
    }

    private func update(member id: String, _ change: (inout ChatMember) -> Void) {
        if let index = members.firstIndex(where: { $0.id == id }) { change(&members[index]) }
        for index in conversations.indices where conversations[index].peer?.id == id { change(&conversations[index].peer!) }
    }

    /// The organisation's members, with their photo, status and job title. Best effort: a failure keeps
    /// what is shown. The live `presence` frames since the last read are older than this answer.
    func loadMembers() async {
        guard let client, !isSample else { return }
        if let list = try? await client.chatMembers() {
            members = list
            presence = [:]
        }
    }

    /// The user's own order and the default of the chat's notifications; a server without them, or a failure, keeps what
    /// is there.
    func loadOrder() async {
        guard let client, !isSample else { return }
        let moves = choiceMoves
        if let read = try? await client.chatHomePreferences(knowsUsual: knowsUsual) {
            order = read.order
            if let knows = read.knowsUsual { knowsUsual = knows }
            if moves == choiceMoves { usualNotifications = read.usual }
        }
    }

    /// The accounts were read (Réglages › Notifications): they tell whether the server has the default.
    func learn(from accounts: [AccountNotification]) {
        if knowsUsual != true, let knows = ChatNotificationSources.knowsUsual(preferences: nil, accounts: accounts) {
            knowsUsual = knows
        }
    }

    /// What the home list shows: the people, the groups and rooms in the user's order, the bots, and what is hidden apart.
    var home: ChatHomeList {
        ChatHomeList(conversations: conversations, rooms: rooms, members: members, me: me?.userId, order: order, bots: bots)
    }

    // MARK: Mute and hide

    /// Applies a choice at once and tells the server; a refusal puts the list back as the server has it.
    func setSettings(_ id: String, notifications: ChatNotifications? = nil, hidden: Bool? = nil) async -> Bool {
        guard conversation(id) != nil else { return false }
        return await change {
            self.update(conversation: id) { $0.applying(notifications: notifications, hidden: hidden) }
        } write: { client in
            try await client.chatSetConversationSettings(id: id, notifications: notifications, hidden: hidden)
        }
    }

    /// Sets the phone's switch or the computer's of a conversation; the other one stays as the server holds it.
    func setPlace(_ id: String, phone: Bool? = nil, computer: Bool? = nil) async -> Bool {
        guard conversation(id) != nil else { return false }
        return await change {
            self.update(conversation: id) {
                let now = $0.notificationChoice
                return $0.applying(
                    notifications: ChatNotifications(computer: computer ?? now.computer, phone: phone ?? now.phone))
            }
        } write: { client in
            try await client.chatSetPlace(id: id, phone: phone, computer: computer)
        }
    }

    /// Sets the phone's switch or the computer's of the default of the whole chat, on the same terms. The conversations
    /// that follow it change with it, here at once and then as the server counts them.
    func setUsualPlace(phone: Bool? = nil, computer: Bool? = nil) async -> Bool {
        await change {
            let before = self.usualNotifications
            let next = ChatNotifications(computer: computer ?? before.computer, phone: phone ?? before.phone)
            for index in self.conversations.indices where self.conversations[index].followsDefault(before) {
                self.conversations[index] = self.conversations[index].applying(notifications: next)
            }
            self.usualNotifications = next
        } write: { client in
            try await client.setChatDefaultNotifications(phone: phone, computer: computer)
        }
    }

    private func update(conversation id: String, _ next: (ChatConversation) -> ChatConversation) {
        guard let index = conversations.firstIndex(where: { $0.id == id }) else { return }
        conversations[index] = next(conversations[index])
    }

    /// Shows a change at once, then writes it after the ones before it. The list is read again once the last one is done
    /// (the server counts again what is unread), so that a quick second tap is not undone by the answer to the first.
    private func change(
        _ show: @escaping @MainActor () -> Void, write: @escaping @MainActor @Sendable (PlimailClient) async throws -> Void
    ) async -> Bool {
        guard let client, !isSample else {
            show()
            return true
        }
        if choices.pending == 0 {
            beforeChoices = (conversations, usualNotifications)
            acceptedChoices = []
            choiceRefused = false
        }
        choiceMoves += 1
        show()
        let refusal = await choices.run { try await write(client) }
        if let refusal {
            choiceRefused = true
            if (refusal as? PlimailError) == .rejected(PlimailClient.usualUnknown, message: nil) { knowsUsual = false }
        } else {
            acceptedChoices.append(show)
        }
        guard choices.pending == 0 else { return refusal == nil }
        choiceMoves += 1
        if choiceRefused, let before = beforeChoices {
            // Back at once, whether or not the server can be read, with what did go through.
            let old = Dictionary(before.conversations.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            conversations = conversations.map { now in old[now.id].map { now.restoringChoices(of: $0) } ?? now }
            usualNotifications = before.usual
            for show in acceptedChoices { show() }
        }
        beforeChoices = nil
        acceptedChoices = []
        await refresh()
        return refusal == nil
    }

    /// Takes a voice room off the user's list or puts it back.
    func setRoomHidden(_ id: String, _ hidden: Bool) async -> Bool {
        if let index = rooms.firstIndex(where: { $0.id == id }) { rooms[index].hidden = hidden }
        guard let client, !isSample else { return true }
        do {
            try await client.chatSetRoomSettings(id: id, hidden: hidden)
            await refreshRooms()
            return true
        } catch {
            await refreshRooms()
            return false
        }
    }

    /// The people of one conversation, for a group's management sheet.
    func conversationMembers(_ id: String) async throws -> [ChatMember] {
        guard let client, !isSample else {
            return members.filter { $0.id != me?.userId } + members.filter { $0.id == me?.userId }
        }
        return try await client.chatConversationMembers(conversationId: id)
    }

    /// The people a direct message can go to: the organisation's members but the user.
    var others: [ChatMember] {
        members.filter { $0.id != me?.userId }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// The newest page of a thread, merged with what is already there.
    func loadThread(_ id: String) async {
        guard let client, !isSample else { markRead(id); return }
        let wasDetached = detached.contains(id)
        let begun = freshness.begin()
        let drops = forgotten[id]
        let before = Set((threads[id] ?? []).map(\.id))
        do {
            let page = try await client.chatMessages(conversationId: id, limit: 50)
            guard forgotten[id] == drops else { return }
            if detached.contains(id) {
                // A page around an old message was opened while this one was on its way: it stays on the screen.
                guard wasDetached else { return }
                // The newest messages take the place of the old page, never joined to it (there may be a gap). Until they
                // are here the old page stays: offline, nothing is lost.
                detached.remove(id)
                threads[id] = ChatThread.rejoined(page.messages, held: heldBack.removeValue(forKey: id) ?? [])
                hasOlder[id] = page.hasMore
            } else {
                let known = threads[id] != nil
                threads[id] = ChatThread.merged(threads[id] ?? [], with: page.messages)
                if !known { hasOlder[id] = page.hasMore }
                if !page.hasMore, conversation(id)?.kind == .direct {
                    threads[id] = ChatThread.withoutCleared(threads[id] ?? [], before: before, page: page.messages)
                    hasOlder[id] = false
                }
            }
            freshness.end(id, begun)
            if let last = page.messages.last(where: { !$0.isDeleted }) { noteLast(last) }
            // The app was away while this answer was on its way: it is asked for once more.
            if openId == id, !isCurrent(id) { catchUp() } else { markRead(id) }
        } catch {
            guard forgotten[id] == drops else { return }
            if threads[id] == nil { threads[id] = [] }
        }
        await loadWebhooks(id)
    }

    /// Reads which webhooks of a team the user made, when that matters (`ChatDeleteRights.needsWebhooks`). A failure
    /// leaves the last answer: the menu then offers less, never more.
    private func loadWebhooks(_ id: String) async {
        guard let client, !isSample, let conversation = conversation(id),
            ChatDeleteRights.needsWebhooks(
                conversation: conversation, userId: me?.userId, isAdmin: me?.isAdmin == true, messages: threads[id] ?? [])
        else { return }
        guard let hooks = try? await client.chatWebhooks(conversationId: id) else { return }
        mineWebhooks[id] = Set(hooks.filter(\.mine).map(\.id))
    }

    /// Drops the page read around an old message, for a conversation that opens again: it opens on its newest messages.
    func forgetOldPage(_ id: String) {
        guard detached.remove(id) != nil else { return }
        heldBack[id] = nil
        threads[id] = nil
        hasOlder[id] = nil
    }

    /// Reads the messages around `seq` (an original that is not on hand) and says the id of the message there, nil when
    /// it cannot be read. A page that touches what is on hand is joined to it; any other replaces it, and the thread
    /// then waits for `loadThread` to go back to the newest messages.
    func loadAround(_ seq: String, in id: String) async -> String? {
        guard let client, !isSample else { return nil }
        let drops = forgotten[id]
        guard let page = try? await client.chatMessages(conversationId: id, around: seq, limit: 50),
            forgotten[id] == drops,
            let target = page.messages.first(where: { $0.seq == seq })
        else { return nil }
        let have = threads[id] ?? []
        if let first = have.first, let last = have.last, let from = page.messages.first, let to = page.messages.last,
            from.order <= last.order, to.order >= first.order
        {
            threads[id] = ChatThread.merged(have, with: page.messages)
            if from.order < first.order { hasOlder[id] = page.hasBefore ?? page.hasMore }
            if page.hasAfter == false, detached.remove(id) != nil {
                threads[id] = ChatThread.rejoined(threads[id] ?? [], held: heldBack.removeValue(forKey: id) ?? [])
            }
        } else {
            threads[id] = page.messages
            hasOlder[id] = page.hasBefore ?? page.hasMore
            if page.hasAfter != false { detached.insert(id) } else { detached.remove(id) }
        }
        return target.id
    }

    /// The server knows replies (its messages carry `replyTo`): « Répondre » sends `replyTo`; otherwise it writes the
    /// quote in the text, as before. Nothing on hand to tell (no message yet) counts as knowing.
    func knowsReplies(in id: String) -> Bool {
        isSample || (threads[id] ?? []).first(where: { $0.replyKnown }) != nil || (threads[id] ?? []).isEmpty
    }

    /// What a reply shows of its original in the sample (no server to say it).
    private func sampleQuote(_ original: String, in id: String) -> ChatReplyTo? {
        guard let source = threads[id]?.first(where: { $0.id == original }) else { return nil }
        let shown = source.shownAsOriginal
        return ChatReplyTo(
            id: source.id, seq: source.seq, authorId: source.authorId, authorName: source.authorName,
            excerpt: shown.excerpt, attachment: shown.attachment, deleted: shown.deleted)
    }

    /// Puts what the replies to a message that was edited or deleted show of it, wherever they are at hand.
    private func apply(quote: ChatReplyTo?, in id: String) {
        guard let quote else { return }
        if let list = threads[id] { threads[id] = ChatReplies.applying(quote, to: list) }
        if let list = heldBack[id] { heldBack[id] = ChatReplies.applying(quote, to: list) }
    }

    func loadOlder(_ id: String) async {
        guard let client, !isSample, hasOlder[id] == true, let first = threads[id]?.first else { return }
        guard let page = try? await client.chatMessages(conversationId: id, before: first.seq, limit: 50),
            // Another page took the place of this one meanwhile (the original of a reply, or the newest messages).
            threads[id]?.first?.id == first.id
        else { return }
        threads[id] = ChatThread.merged(threads[id] ?? [], with: page.messages)
        hasOlder[id] = page.hasMore
        await loadWebhooks(id)
    }

    // MARK: Writing

    /// Sends `text` and `files`; the message appears once the server has stored it. The files go up first, one after
    /// the other (`progress` gets the share of all the bytes sent, 0 to 1); when one fails the ones already up are
    /// dropped and the error is thrown, so that nothing is half sent and the draft stays whole.
    @discardableResult
    func send(
        _ text: String, files: [ChatDraftFile] = [], in id: String, title: String? = nil, parentId: String? = nil,
        replyTo: String? = nil, progress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> ChatMessage? {
        if isSample {
            let sent = files.map {
                ChatAttachment(
                    id: $0.id.uuidString, filename: $0.filename, contentType: $0.contentType, size: $0.data.count,
                    inline: $0.isImage, url: "")
            }
            let message = ChatMessage(
                id: UUID().uuidString, seq: String((threads[id]?.last?.order ?? 0) + 1), conversationId: id,
                authorId: me?.userId, authorName: "Moi", text: text, createdAt: Date(), attachments: sent,
                replyTo: replyTo.flatMap { sampleQuote($0, in: id) })
            received(message)
            return message
        }
        guard let client else { return nil }
        let largest = features.maxAttachmentBytes
        if let big = files.first(where: { $0.data.count > largest }) {
            throw ChatSendError.tooLarge(big.filename, largest)
        }
        let total = max(1, files.reduce(0) { $0 + $1.data.count })
        var done = 0
        var uploaded: [ChatAttachment] = []
        do {
            for file in files {
                let before = done
                let attachment = try await client.chatUpload(
                    conversationId: id, filename: file.filename, contentType: file.contentType, data: file.data,
                    progress: progress.map { report in
                        { @Sendable share in report(min(1, (Double(before) + share * Double(file.data.count)) / Double(total))) }
                    })
                uploaded.append(attachment)
                done += file.data.count
            }
            let message = try await client.chatSend(
                conversationId: id, text: text, attachmentIds: uploaded.map(\.id), title: title, parentId: parentId,
                replyTo: replyTo)
            progress?(1)
            received(message)
            postsLive(message)
            return message
        } catch {
            for attachment in uploaded {
                try? await client.chatDeleteAttachment(conversationId: id, attachmentId: attachment.id)
            }
            throw error
        }
    }

    /// Uploads a recorded voice note with its length and waveform, then sends it as a message of its own (no text).
    /// A note uploaded but not sent (the send failed) is dropped, so nothing waits on the server for nothing.
    func sendVoice(
        _ take: VoiceTake, in id: String, replyTo: String? = nil, progress: (@Sendable (Double) -> Void)? = nil
    ) async throws {
        if take.bytes > VoiceNote.maxBytes || take.durationMs > VoiceNote.maxMs { throw ChatSendError.voiceTooLarge }
        if isSample {
            let voice = ChatVoice(
                durationMs: take.durationMs, waveform: take.waveform, transcript: ChatVoiceTranscript(status: .unavailable))
            let sent = ChatAttachment(
                id: UUID().uuidString, filename: take.filename, contentType: take.contentType, size: take.bytes, url: take.url.absoluteString,
                voice: voice)
            let message = ChatMessage(
                id: UUID().uuidString, seq: String((threads[id]?.last?.order ?? 0) + 1), conversationId: id,
                authorId: me?.userId, authorName: "Moi", text: "", createdAt: Date(), attachments: [sent])
            received(message)
            return
        }
        guard let client else { return }
        let data = try Data(contentsOf: take.url)
        let uploaded = try await client.chatUpload(
            conversationId: id, filename: take.filename, contentType: take.contentType, data: data,
            voice: (take.durationMs, take.waveform), progress: progress)
        do {
            let message = try await client.chatSend(
                conversationId: id, text: "", attachmentIds: [uploaded.id], replyTo: replyTo)
            progress?(1)
            received(message)
        } catch {
            try? await client.chatDeleteAttachment(conversationId: id, attachmentId: uploaded.id)
            throw error
        }
    }

    /// Asks for the summary of a note (any member may); the thread shows it at once, and the `voice` frame brings it to
    /// the others.
    func summarize(_ attachment: ChatAttachment, of message: ChatMessage) async throws {
        guard let client, !isSample else { return }
        let result = try await client.chatSummarizeVoice(conversationId: message.conversationId, attachmentId: attachment.id)
        var transcript = result.transcript
        if transcript.summary == nil { transcript.summary = result.summary }
        setTranscript(transcript, attachmentId: attachment.id, messageId: message.id, in: message.conversationId)
    }

    private func setTranscript(_ transcript: ChatVoiceTranscript, attachmentId: String, messageId: String, in id: String) {
        guard let index = threads[id]?.firstIndex(where: { $0.id == messageId }),
            let at = threads[id]?[index].attachments.firstIndex(where: { $0.id == attachmentId }),
            threads[id]?[index].attachments[at].voice != nil
        else { return }
        threads[id]?[index].attachments[at].voice?.transcript = transcript
    }

    /// Puts the user's `emoji` on a message, or takes it off when it is already there: the thread shows it at once and
    /// the server's answer (or a failure, which puts things back) settles it.
    func toggleReaction(_ emoji: String, on message: ChatMessage) async throws {
        let id = message.conversationId
        let mine = message.reactions.first { $0.emoji == emoji }?.me == true
        var reactions = message.reactions
        if let index = reactions.firstIndex(where: { $0.emoji == emoji }) {
            reactions[index].count += mine ? -1 : 1
            reactions[index].me = !mine
            if reactions[index].count <= 0 { reactions.remove(at: index) }
        } else {
            reactions.append(ChatReaction(emoji: emoji, count: 1, me: true))
        }
        setReactions(reactions, of: message.id, in: id)
        guard let client, !isSample else { return }
        do {
            let settled =
                mine
                ? try await client.chatRemoveReaction(conversationId: id, messageId: message.id, emoji: emoji)
                : try await client.chatAddReaction(conversationId: id, messageId: message.id, emoji: emoji)
            setReactions(settled, of: message.id, in: id)
        } catch {
            setReactions(message.reactions, of: message.id, in: id)
            throw error
        }
    }

    private func setReactions(_ reactions: [ChatReaction], of messageId: String, in id: String) {
        patchDetails { message in
            guard message.id == messageId else { return nil }
            var changed = message
            changed.reactions = reactions
            return changed
        }
        guard let index = threads[id]?.firstIndex(where: { $0.id == messageId }) else { return }
        threads[id]?[index].reactions = reactions
    }

    /// Changes the text of the user's own message; the thread shows it with « (modifié) » once the server has said so.
    func edit(_ message: ChatMessage, to text: String) async throws {
        if isSample {
            var changed = message
            changed.text = text
            changed.editedAt = Date()
            replace(changed)
            return
        }
        guard let client else { return }
        let changed = try await client.chatEditMessage(conversationId: message.conversationId, messageId: message.id, text: text)
        replace(changed)
        postsLive(changed)
    }

    /// The post a list row asked to edit (« Modifier » on a row): the post opens with its editor.
    var pendingEdit: String?

    /// Changes a post's text and, when renamed, its title. The list and the open post are read again: the server names the
    /// post, so a new title or a new first line changes what the rows say. Nothing is kept on a failure: the caller keeps
    /// what was typed. `expected` is the version the editor opened (nil: no check, a save that replaces what was written
    /// meanwhile); when the post changed since, the server refuses (`chat_edit_conflict`) and the post is read again, so
    /// that the editor can show what is there now.
    func editPost(_ post: ChatMessage, text: String, title: String?, expected: ChatEditStamp?) async throws {
        guard let client, !isSample else { return }
        do {
            let changed = try await client.chatEditMessage(
                conversationId: post.conversationId, messageId: post.id, text: text, title: title, expectedEditedAt: expected)
            replace(changed)
        } catch {
            if ChatPostEdit.isConflict(error) { await reloadPosts(post.conversationId, touching: post.id) }
            throw error
        }
        await reloadPosts(post.conversationId, touching: post.id)
    }

    /// Deletes the user's own message: it stays in its place as « Message supprimé ».
    func delete(_ message: ChatMessage) async throws {
        if isSample {
            var gone = message
            gone.text = ""
            gone.attachments = []
            gone.reactions = []
            gone.gifs = []
            gone.card = nil
            gone.deletedAt = Date()
            replace(gone)
            return
        }
        guard let client else { return }
        // Deleting a message someone else already deleted is no error on the server: it answers the deleted message.
        let gone = try await client.chatDeleteMessage(conversationId: message.conversationId, messageId: message.id)
        replace(gone)
        // A manager's delete of a post takes its replies with it: the thread and the list are read again.
        // On an old page the message is already shown as deleted: reading the newest would take the user away from it.
        if !detached.contains(message.conversationId) { await loadThread(message.conversationId) }
        await refresh()
        await reloadPosts(message.conversationId, touching: ChatPostList.affected(by: message).postId)
    }

    /// Puts a message the server changed (an edit, a delete) in its place in its thread and, when it is the one the list
    /// previews, in the list.
    private func replace(_ message: ChatMessage) {
        let id = message.conversationId
        patchDetails { $0.id == message.id ? message : nil }
        if let index = threads[id]?.firstIndex(where: { $0.id == message.id }) { threads[id]?[index] = message }
        if let index = heldBack[id]?.firstIndex(where: { $0.id == message.id }) { heldBack[id]?[index] = message }
        guard !message.isDeleted, let index = conversations.firstIndex(where: { $0.id == id }),
            conversations[index].lastMessage?.seq == message.seq
        else { return }
        conversations[index].lastMessage = ChatLastMessage(message)
    }

    /// Renames a group and/or replaces its people (its creator or an organisation admin); the list is read again.
    func updateGroup(_ id: String, name: String?, memberIds: [String]?) async throws {
        guard let client, !isSample else {
            if let name, let index = conversations.firstIndex(where: { $0.id == id }) { conversations[index].name = name }
            return
        }
        _ = try await client.chatUpdateTeam(id: id, name: name, memberIds: memberIds)
        await refresh()
    }

    /// Leaves or deletes a channel, or deletes a direct message for oneself, then drops all of it. One that is gone already
    /// (another device) counts as done.
    func remove(_ removal: ChatRemoval, _ id: String) async throws {
        if let client, !isSample {
            do {
                switch removal {
                case .leaveChannel: try await client.chatLeaveTeam(id: id)
                case .deleteChannel: try await client.chatDeleteTeam(id: id)
                case .deleteDirect: try await client.chatDeleteDirect(id: id)
                }
            } catch let refusal as ChatAPIError where refusal.code == "chat_not_found" {
            }
        }
        forget(id)
    }

    /// Drops what the phone holds of a conversation: the list's row, its messages and posts (kept in memory only), its
    /// notifications. A read of the list or of the thread asked for before does not bring them back.
    private func forget(_ id: String) {
        choiceMoves += 1
        forgotten[id, default: 0] += 1
        if openId == id { openId = nil }
        conversations.removeAll { $0.id == id }
        threads[id] = nil
        hasOlder[id] = nil
        detached.remove(id)
        heldBack[id] = nil
        mineWebhooks[id] = nil
        postLists[id] = nil
        postsHasMore[id] = nil
        postsLoad[id] = nil
        for (post, detail) in postDetails where detail.post.conversationId == id {
            postDetails[post] = nil
            postLoad[post] = nil
        }
        carriedDrafts[id] = nil
        if !isSample { PushCenter.shared.clearChat(id) }
    }

    /// « Marquer comme non lu »: shown at once, then as the server counts it. The conversation is closed first, or the app's
    /// own read mark would undo it.
    func markUnread(_ id: String) async -> Bool {
        guard let index = conversations.firstIndex(where: { $0.id == id }) else { return false }
        if openId == id { openId = nil }
        choiceMoves += 1
        conversations[index].countUnread()
        guard let client, !isSample else { return true }
        do {
            try await client.chatMarkUnread(conversationId: id)
            await refresh()
            return true
        } catch {
            await refresh()
            return false
        }
    }

    /// A group of `members` named `name`; returns its conversation. Its creator may manage it.
    func createGroup(name: String, members: [ChatMember]) async throws -> ChatConversation {
        guard let client else {
            let own = ChatConversation(id: "team-\(name)", kind: .team, name: name, createdBy: me?.userId)
            conversations = Self.sorted(conversations + [own])
            return own
        }
        // The creator is in the group they make (the server adds a member who is not an admin; an admin's own group would
        // otherwise be one they cannot see).
        var ids = members.map(\.id)
        if let me = userId, !ids.contains(me) { ids.append(me) }
        let team = try await client.chatCreateTeam(name: name, memberIds: ids)
        await refresh()
        if let found = conversation(team.id) ?? conversations.first(where: { $0.name.caseInsensitiveCompare(team.name) == .orderedSame }) {
            return found
        }
        let created = ChatConversation(id: team.id, kind: .team, name: team.name)
        conversations = Self.sorted(conversations + [created])
        return created
    }

    /// The direct message with `member`, opened (created the first time).
    func openDirect(with member: ChatMember) async throws -> ChatConversation {
        // A hidden direct message is shown again by opening it: the server does that, so it is asked.
        if let existing = conversations.first(where: { $0.peer?.id == member.id }), !existing.isHidden { return existing }
        guard let client else {
            return ChatConversation(id: "direct-\(member.id)", kind: .direct, name: member.name, peer: member)
        }
        let conversation = try await client.chatOpenDirect(userId: member.id)
        if let index = conversations.firstIndex(where: { $0.id == conversation.id }) {
            conversations[index].hidden = conversation.hidden
        } else {
            conversations = Self.sorted(conversations + [conversation])
        }
        return conversation
    }

    /// Moves the read mark to the newest message of the conversation, here at once and then on the server.
    /// Not while an old page is on the screen: the newest messages were not seen, and its last one is no read mark. Nor
    /// while the user sees something else (another tab, another app, the lock screen, another post of the channel), nor
    /// while the thread misses a message: its notification stays too (`ChatReadMark`).
    func markRead(_ id: String) {
        guard let index = conversations.firstIndex(where: { $0.id == id }),
            let last = readMark(conversations[index]).seq
        else { return }
        if !isSample { PushCenter.shared.clearChat(id) }
        let conversation = conversations[index]
        guard conversation.needsReadMark(upTo: last) else { return }
        // Clears the dot of a new channel too, so that the mark is said once.
        conversations[index].countRead()
        if ChatThread.isAfter(last, conversation.lastReadSeq) { conversations[index].lastReadSeq = last }
        guard let client, !isSample else { return }
        Task { try? await client.chatMarkRead(conversationId: id, seq: last) }
    }

    /// « Marquer comme lu » of the list: up to the last message the list knows, whether its thread was read or not. False when
    /// the server refused it: the list is then read again.
    func markAllRead(_ id: String) async -> Bool {
        guard let index = conversations.firstIndex(where: { $0.id == id }) else { return false }
        let last = conversations[index].lastMessage?.seq ?? "0"
        if !isSample { PushCenter.shared.clearChat(id) }
        conversations[index].countRead()
        if ChatThread.isAfter(last, conversations[index].lastReadSeq) { conversations[index].lastReadSeq = last }
        guard let client, !isSample else { return true }
        do {
            try await client.chatMarkRead(conversationId: id, seq: last)
            return true
        } catch {
            await refresh()
            return false
        }
    }

    private func readMark(_ conversation: ChatConversation) -> ChatReadMark {
        let id: String = conversation.id
        return ChatReadMark(
            inFront: inFront, detached: detached.contains(id), current: isCurrent(id), loaded: threads[id],
            lastMessage: conversation.lastMessage?.seq, lastRead: conversation.lastReadSeq, openPost: openPost,
            me: me?.userId, isNew: conversation.isNew == true)
    }

    /// The sample has no server to miss anything from.
    private func isCurrent(_ id: String) -> Bool { client == nil || isSample || freshness.isCurrent(id) }

    /// The conversation on screen is marked read, after its thread was read again when messages are missing in it.
    func catchUp() {
        guard let openId, let conversation = conversation(openId) else { return }
        guard readMark(conversation).readsAgain else { return markRead(openId) }
        Task { await coalesced("T:" + openId) { await loadThread(openId) } }
    }

    // MARK: Posts

    /// Runs `work` unless the same read is under way, in which case it runs once more when that one ends.
    private func coalesced(_ key: String, _ work: () async -> Void) async {
        if reading.contains(key) {
            readAgain.insert(key)
            return
        }
        reading.insert(key)
        repeat {
            readAgain.remove(key)
            await work()
        } while readAgain.contains(key)
        reading.remove(key)
    }

    /// The newest page of a posts channel's list, over what is already there (the older pages stay). A failure with a
    /// list on screen leaves it; with none, the screen offers a retry.
    func loadPosts(_ id: String) async {
        guard let client, !isSample else { postsLoad[id] = .ready; postLists[id] = postLists[id] ?? []; return }
        if postLists[id] == nil { postsLoad[id] = .loading }
        await coalesced("L:" + id) {
            do {
                let page = try await client.chatPosts(conversationId: id)
                let known = postLists[id] != nil
                postLists[id] = ChatPostList.refreshed(postLists[id] ?? [], firstPage: page)
                if !known || !page.hasMore { postsHasMore[id] = page.hasMore }
                postsLoad[id] = .ready
            } catch {
                if postLists[id] == nil { postsLoad[id] = .failed }
            }
        }
    }

    /// The next, older page of the list.
    func loadMorePosts(_ id: String) async {
        guard let client, !isSample, postsHasMore[id] == true, let last = postLists[id]?.last else { return }
        guard let page = try? await client.chatPosts(conversationId: id, before: last.cursor) else { return }
        postLists[id] = ChatPostList.appended(postLists[id] ?? [], page: page.posts)
        postsHasMore[id] = page.hasMore
    }

    /// One post with its replies. A failure with the post on screen leaves it.
    func loadPost(_ conversationId: String, _ postId: String) async {
        guard let client, !isSample else { return }
        if postDetails[postId] == nil { postLoad[postId] = .loading }
        await coalesced("P:" + postId) {
            do {
                postDetails[postId] = try await client.chatPost(conversationId: conversationId, postId: postId)
                postLoad[postId] = .ready
            } catch {
                if postDetails[postId] == nil { postLoad[postId] = .failed }
            }
        }
    }

    /// Whether `messageId` (a pushed message) is a post of this posts channel: then it is the post to open. A reply, or
    /// anything else, is not (the push does not say which post a reply belongs to).
    func resolvePost(conversationId: String, messageId: String) async -> String? {
        guard let client, !isSample, conversation(conversationId)?.isPostsChannel == true else { return nil }
        guard let detail = try? await client.chatPost(conversationId: conversationId, postId: messageId) else { return nil }
        postDetails[messageId] = detail
        postLoad[messageId] = .ready
        return messageId
    }

    /// A message of a posts channel arrived, was edited or deleted: the list, and the post it belongs to when open here,
    /// are read again.
    private func postsLive(_ message: ChatMessage) {
        let id = message.conversationId
        guard !isSample, conversation(id)?.isPostsChannel == true else { return }
        if postLists[id] != nil { Task { await loadPosts(id) } }
        let post = ChatPostList.affected(by: message).postId
        if postDetails[post] != nil { Task { await loadPost(id, post) } }
    }

    /// After a delete: the list, and the open post when it is the one touched, are read again.
    private func reloadPosts(_ id: String, touching post: String) async {
        guard !isSample, conversation(id)?.isPostsChannel == true else { return }
        await loadPosts(id)
        if postDetails[post] != nil { await loadPost(id, post) }
    }

    /// Takes a link card off the user's own message; the server's answer is the message as everyone now sees it.
    func removePreview(_ preview: ChatLinkPreview, of message: ChatMessage) async throws {
        guard let client, !isSample else { return }
        let changed = try await client.chatRemovePreview(
            conversationId: message.conversationId, messageId: message.id, previewId: preview.id)
        replace(changed)
    }

    /// Deletes a post from the list (its replies go with it for a manager); the list and the thread are read again.
    func deletePost(_ post: ChatPostSummary, in id: String) async throws {
        guard let client, !isSample else { return }
        let gone = try await client.chatDeleteMessage(conversationId: id, messageId: post.id)
        replace(gone)
        await loadThread(id)
        await refresh()
        await reloadPosts(id, touching: post.id)
    }

    /// Changes one message wherever an open post holds it: `change` returns its new form, nil when it is another.
    private func patchDetails(_ change: (ChatMessage) -> ChatMessage?) {
        for (id, detail) in postDetails {
            var next = detail
            if let new = change(detail.post) {
                next.post = new
            } else if let index = detail.replies.firstIndex(where: { change($0) != nil }), let new = change(detail.replies[index]) {
                next.replies[index] = new
            } else {
                continue
            }
            postDetails[id] = next
        }
    }

    // MARK: Live

    func handle(_ event: ChatEvent) {
        switch event {
        case .message(let message):
            messageEndsTyping(message)
            received(message)
            postsLive(message)
        case .read(let id, let seq):
            guard let index = conversations.firstIndex(where: { $0.id == id }) else { return }
            if !ChatThread.isAfter(seq, conversations[index].lastReadSeq) { return }
            conversations[index].lastReadSeq = seq
            if let last = threads[id]?.last?.seq ?? conversations[index].lastMessage?.seq, !ChatThread.isAfter(last, seq) {
                conversations[index].countRead()
            }
        case .conversationsChanged:
            Task { await refresh() }
        case .reaction(let id, let messageId, let reactions):
            setReactions(reactions, of: messageId, in: id)
        case .presence(let next):
            presence[next.userId] = next
            if next.userId == me?.userId, var mine = myPresence {
                mine.effective = next
                myPresence = mine
            }
        case .profile:
            // The photo, the name, the status or the title of a member: the members and the peers carry them.
            Task { await refresh() }
        case .edit(let message, let quote):
            replace(message)
            apply(quote: quote, in: message.conversationId)
            postsLive(message)
        case .voice(let id, let messageId, let attachmentId, let transcript):
            setTranscript(transcript, attachmentId: attachmentId, messageId: messageId, in: id)
        case .delete(let message, let quote):
            replace(message)
            apply(quote: quote, in: message.conversationId)
            postsLive(message)
            // The previews, the unread counts and the badge may change.
            if !isSample { Task { await refresh() } }
        case .botsChanged:
            Task { await refreshBots() }
        case .roomsChanged:
            // Who is in a room, or the rooms themselves: the list is read again (and `chat.me` says if rooms still exist).
            if roomsEnabled { Task { await refreshRooms() } }
        }
    }

    private func received(_ message: ChatMessage) {
        let id = message.conversationId
        let away = detached.contains(id)
        if away {
            heldBack[id] = ChatThread.merged(heldBack[id] ?? [], with: [message])
        } else if threads[id] != nil {
            threads[id] = ChatThread.merged(threads[id] ?? [], with: [message])
        }
        guard let index = conversations.firstIndex(where: { $0.id == id }) else {
            // A conversation this phone does not know yet: the list is read again.
            if !isSample { Task { await refresh() } }
            return
        }
        let isNew = conversations[index].lastMessage.map { ChatThread.isAfter(message.seq, $0.seq) } ?? true
        var conversation = conversations[index]
        if isNew { conversation.lastMessage = ChatLastMessage(message) }
        conversation.lastMessageAt = max(conversation.lastMessageAt ?? message.createdAt, message.createdAt)
        let mine = !message.webhook && message.authorId == me?.userId
        let covered = openPost.map { $0 != message.id && $0 != message.parentId } ?? false
        let unseen: Bool = openId != id || away || !inFront || covered || !isCurrent(id)
        if isNew && !mine && unseen { conversation.countArrival() }
        conversations[index] = conversation
        conversations = Self.sorted(conversations)
        if openId == id { catchUp() }
    }

    /// Keeps the list's one-line preview of a conversation current with a message just read.
    private func noteLast(_ message: ChatMessage) {
        guard let index = conversations.firstIndex(where: { $0.id == message.conversationId }) else { return }
        if conversations[index].lastMessage.map({ ChatThread.isAfter(message.seq, $0.seq) }) ?? true {
            conversations[index].lastMessage = ChatLastMessage(message)
        }
    }

    // MARK: Sample

    private func seedSample() {
        me = ChatMe(org: ChatOrg(id: "o", name: "Lac"), role: "member", userId: "me")
        let now = Date()
        let camille = ChatMember(id: "u2", username: "camille", displayName: "Camille Roy", online: true)
        conversations = [
            ChatConversation(id: "c1", kind: .team, name: "general", unread: 2, lastMessageAt: now),
            ChatConversation(id: "c2", kind: .direct, name: "Camille Roy", peer: camille, lastMessageAt: now.addingTimeInterval(-7200)),
        ]
        let first = ChatMessage(
            id: "m1", seq: "1", conversationId: "c2", authorId: "u2", authorName: "Camille Roy",
            text: "Tu as vu le budget ?", createdAt: now.addingTimeInterval(-7300))
        let second = ChatMessage(
            id: "m2", seq: "2", conversationId: "c1", authorId: "u2", authorName: "Camille Roy",
            text: "Réunion à 14 h en salle B.", createdAt: now)
        threads = ["c2": [first], "c1": [second]]
        conversations[0].lastMessage = ChatLastMessage(second)
        conversations[1].lastMessage = ChatLastMessage(first)
        members = [camille]
        phase = .ready
    }
}

/// The conversation open on screen, readable from any thread: the notification delegate (`willPresent`) runs off the main
/// thread and must not show a banner for the conversation the user is looking at.
final class OpenConversation: @unchecked Sendable {
    static let shared = OpenConversation()
    private let lock = NSLock()
    private var current: String?

    var id: String? {
        get { lock.withLock { current } }
        set { lock.withLock { current = newValue } }
    }
}

/// Why a message could not go before anything was sent.
enum ChatSendError: Error, Equatable {
    case tooLarge(String, Int)
    /// A voice note over 8 Mio or 5 minutes.
    case voiceTooLarge
}
