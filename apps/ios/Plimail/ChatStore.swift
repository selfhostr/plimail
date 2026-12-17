import Foundation
import Observation
import PlimailKit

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
    /// The newest message of each conversation, for its row.
    private(set) var previews: [String: ChatMessage] = [:]
    private(set) var threads: [String: [ChatMessage]] = [:]
    private(set) var hasOlder: [String: Bool] = [:]
    private(set) var members: [ChatMember] = []
    /// The conversation whose thread is on screen: its new messages are read at once.
    var openId: String?

    private let client: PlimailClient?
    private let isSample: Bool

    init(client: PlimailClient?, sample: Bool = false) {
        self.client = client
        isSample = sample
        if sample { seedSample() }
    }

    var totalUnread: Int { conversations.reduce(0) { $0 + $1.unread } }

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
                previews = [:]
                phase = .noOrganisation
                return
            }
            let list = try await client.chatConversations()
            conversations = Self.sorted(list)
            phase = .ready
            await loadPreviews(client)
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

    /// The last message of each conversation whose preview is missing or older than its `lastMessageAt`.
    private func loadPreviews(_ client: PlimailClient) async {
        let stale = conversations.filter { conversation in
            guard let at = conversation.lastMessageAt else { return false }
            guard let preview = previews[conversation.id] else { return true }
            return preview.createdAt < at
        }
        let found = await withTaskGroup(of: (String, ChatMessage?).self) { group in
            for conversation in stale.prefix(40) {
                group.addTask {
                    let page = try? await client.chatMessages(conversationId: conversation.id, limit: 1)
                    return (conversation.id, page?.messages.last)
                }
            }
            var all: [String: ChatMessage] = [:]
            for await (id, message) in group { if let message { all[id] = message } }
            return all
        }
        for (id, message) in found { previews[id] = message }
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
            if let last = page.messages.last { previews[id] = last }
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

    /// Sends `text`; the message appears once the server has stored it.
    func send(_ text: String, in id: String) async throws {
        if isSample {
            let message = ChatMessage(
                id: UUID().uuidString, seq: String((threads[id]?.last?.order ?? 0) + 1), conversationId: id,
                authorId: me?.userId, authorName: "Moi", text: text, createdAt: Date())
            received(message)
            return
        }
        guard let client else { return }
        let message = try await client.chatSend(conversationId: id, text: text)
        received(message)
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
            let last = threads[id]?.last ?? previews[id]
        else { return }
        let conversation = conversations[index]
        guard conversation.unread > 0 || ChatThread.isAfter(last.seq, conversation.lastReadSeq) else { return }
        conversations[index].unread = 0
        conversations[index].mentioned = false
        conversations[index].lastReadSeq = last.seq
        guard let client, !isSample else { return }
        Task { try? await client.chatMarkRead(conversationId: id, seq: last.seq) }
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
            if let last = previews[id] ?? threads[id]?.last, !ChatThread.isAfter(last.seq, seq) {
                conversations[index].unread = 0
                conversations[index].mentioned = false
            }
        case .conversationsChanged:
            Task { await refresh() }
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
        let isNew = previews[id].map { ChatThread.isAfter(message.seq, $0.seq) } ?? true
        if isNew { previews[id] = message }
        var conversation = conversations[index]
        conversation.lastMessageAt = max(conversation.lastMessageAt ?? message.createdAt, message.createdAt)
        let mine = !message.webhook && message.authorId == me?.userId
        if isNew && !mine && openId != id { conversation.unread += 1 }
        conversations[index] = conversation
        conversations = Self.sorted(conversations)
        if openId == id { markRead(id) }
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
        previews = ["c2": first, "c1": second]
        members = [camille]
        phase = .ready
    }
}
