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
    private(set) var hasOlder: [String: Bool] = [:]
    private(set) var members: [ChatMember] = []
    /// What each member shows (`chat.presence`), by user id; a member not in it shows what `online` says.
    private(set) var presence: [String: ChatPresence] = [:]
    /// The chat photos (`chat.profiles`), by user id: a path on the server, in the chat only.
    private(set) var profiles: [String: ChatProfile] = [:]
    /// The user's own presence settings, once read (Réglages › Messagerie).
    private(set) var myPresence: ChatPresenceSettings?
    /// The conversation whose thread is on screen: its new messages are read at once.
    var openId: String?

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
    var totalUnread: Int { phase == .ready ? conversations.reduce(0) { $0 + $1.unread } : (me?.unreadTotal ?? 0) }

    var features: ChatFeatures { me?.features ?? ChatFeatures() }

    /// An organisation admin may create groups; the server refuses anyone else.
    var canCreateGroups: Bool { me?.isAdmin == true }

    var userId: String? { me?.userId }

    func conversation(_ id: String) -> ChatConversation? { conversations.first { $0.id == id } }

    // MARK: Reading

    /// The organisation and the conversations. A failure keeps what is shown and says so only when nothing is.
    func refresh() async {
        guard let client, !isSample else { return }
        if phase == .idle { phase = .loading }
        do {
            let me = try await client.chatMe()
            self.me = me
            guard me.org != nil else {
                conversations = []
                phase = .noOrganisation
                return
            }
            let list = try await client.chatConversations()
            conversations = Self.sorted(list)
            phase = .ready
            async let presence: Void = loadPresence()
            async let profiles: Void = loadProfiles()
            _ = await (presence, profiles)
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

    /// Only the count of the tab's badge (`chat.me`), for when the tab is not on screen.
    func refreshBadge() async {
        guard let client, !isSample else { return }
        if let me = try? await client.chatMe() { self.me = me }
    }

    /// The presence of the organisation's members. Best effort: a failure keeps the `online` dot.
    func loadPresence() async {
        guard let client, !isSample else { return }
        if let list = try? await client.chatPresence() { presence = Dictionary(list.map { ($0.userId, $0) }, uniquingKeysWith: { $1 }) }
    }

    func loadProfiles() async {
        guard let client, !isSample else { return }
        if let list = try? await client.chatProfiles() { profiles = Dictionary(list.map { ($0.userId, $0) }, uniquingKeysWith: { $1 }) }
    }

    /// The status a member shows: the server's effective one, else online or offline as `chat.members` says.
    func status(of userId: String?, fallbackOnline: Bool = false) -> ChatPresenceStatus {
        guard let userId else { return .offline }
        if let known = presence[userId] { return known.status }
        return fallbackOnline ? .online : .offline
    }

    /// The path of a member's chat photo, nil without one.
    func photoPath(of userId: String?) -> String? { userId.flatMap { profiles[$0]?.photoUrl } }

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
        profiles[profile.userId] = profile
    }

    func removePhoto() async throws {
        guard let client, let id = userId else { return }
        try await client.chatDeletePhoto()
        profiles[id] = ChatProfile(userId: id, photoUrl: nil)
    }

    func loadMembers() async {
        guard let client, !isSample else { return }
        if let list = try? await client.chatMembers() { members = list }
    }

    /// The people a direct message can go to: the organisation's members but the user.
    var others: [ChatMember] {
        members.filter { $0.id != me?.userId }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// The newest page of a thread, merged with what is already there.
    func loadThread(_ id: String) async {
        guard let client, !isSample else { markRead(id); return }
        do {
            let page = try await client.chatMessages(conversationId: id, limit: 50)
            let known = threads[id] != nil
            threads[id] = ChatThread.merged(threads[id] ?? [], with: page.messages)
            if !known { hasOlder[id] = page.hasMore }
            if let last = page.messages.last { noteLast(last) }
            markRead(id)
        } catch {
            if threads[id] == nil { threads[id] = [] }
        }
    }

    func loadOlder(_ id: String) async {
        guard let client, !isSample, hasOlder[id] == true, let first = threads[id]?.first else { return }
        guard let page = try? await client.chatMessages(conversationId: id, before: first.seq, limit: 50) else { return }
        threads[id] = ChatThread.merged(threads[id] ?? [], with: page.messages)
        hasOlder[id] = page.hasMore
    }

    // MARK: Writing

    /// Sends `text` and `files`; the message appears once the server has stored it. The files go up first, one after
    /// the other (`progress` gets the share of all the bytes sent, 0 to 1); when one fails the ones already up are
    /// dropped and the error is thrown, so that nothing is half sent and the draft stays whole.
    func send(_ text: String, files: [ChatDraftFile] = [], in id: String, progress: (@Sendable (Double) -> Void)? = nil)
        async throws
    {
        if isSample {
            let sent = files.map {
                ChatAttachment(
                    id: $0.id.uuidString, filename: $0.filename, contentType: $0.contentType, size: $0.data.count,
                    inline: $0.isImage, url: "")
            }
            let message = ChatMessage(
                id: UUID().uuidString, seq: String((threads[id]?.last?.order ?? 0) + 1), conversationId: id,
                authorId: me?.userId, authorName: "Moi", text: text, createdAt: Date(), attachments: sent)
            received(message)
            return
        }
        guard let client else { return }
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
            let message = try await client.chatSend(conversationId: id, text: text, attachmentIds: uploaded.map(\.id))
            progress?(1)
            received(message)
        } catch {
            for attachment in uploaded {
                try? await client.chatDeleteAttachment(conversationId: id, attachmentId: attachment.id)
            }
            throw error
        }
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
        guard let index = threads[id]?.firstIndex(where: { $0.id == messageId }) else { return }
        threads[id]?[index].reactions = reactions
    }

    /// A group of `members` named `name` (organisation admins only); returns its conversation.
    func createGroup(name: String, members: [ChatMember]) async throws -> ChatConversation {
        guard let client else {
            return ChatConversation(id: "team-\(name)", kind: .team, name: name)
        }
        let team = try await client.chatCreateTeam(name: name, memberIds: members.map(\.id))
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
        if let existing = conversations.first(where: { $0.peer?.id == member.id }) { return existing }
        guard let client else {
            return ChatConversation(id: "direct-\(member.id)", kind: .direct, name: member.name, peer: member)
        }
        let conversation = try await client.chatOpenDirect(userId: member.id)
        if !conversations.contains(where: { $0.id == conversation.id }) {
            conversations = Self.sorted(conversations + [conversation])
        }
        return conversation
    }

    /// Moves the read mark to the newest message of the conversation, here at once and then on the server.
    func markRead(_ id: String) {
        guard let index = conversations.firstIndex(where: { $0.id == id }),
            let last = threads[id]?.last?.seq ?? conversations[index].lastMessage?.seq
        else { return }
        let conversation = conversations[index]
        guard conversation.unread > 0 || ChatThread.isAfter(last, conversation.lastReadSeq) else { return }
        conversations[index].unread = 0
        conversations[index].mentioned = false
        conversations[index].lastReadSeq = last
        guard let client, !isSample else { return }
        Task { try? await client.chatMarkRead(conversationId: id, seq: last) }
    }

    // MARK: Live

    func handle(_ event: ChatEvent) {
        switch event {
        case .message(let message):
            received(message)
        case .read(let id, let seq):
            guard let index = conversations.firstIndex(where: { $0.id == id }) else { return }
            if !ChatThread.isAfter(seq, conversations[index].lastReadSeq) { return }
            conversations[index].lastReadSeq = seq
            if let last = threads[id]?.last?.seq ?? conversations[index].lastMessage?.seq, !ChatThread.isAfter(last, seq) {
                conversations[index].unread = 0
                conversations[index].mentioned = false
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
            Task {
                await loadProfiles()
                await loadMembers()
            }
        }
    }

    private func received(_ message: ChatMessage) {
        let id = message.conversationId
        if threads[id] != nil { threads[id] = ChatThread.merged(threads[id] ?? [], with: [message]) }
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
        if isNew && !mine && openId != id { conversation.unread += 1 }
        conversations[index] = conversation
        conversations = Self.sorted(conversations)
        if openId == id { markRead(id) }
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

/// Why a message could not go before anything was sent.
enum ChatSendError: Error, Equatable {
    case tooLarge(String, Int)
}
