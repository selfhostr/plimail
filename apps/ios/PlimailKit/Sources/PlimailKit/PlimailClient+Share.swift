public import Foundation
public import PlimailShare

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// The chat as the shares see it (PlimailShare): where they can go, and the calls that send one. In the app only: the share
// extension has no session.

extension ShareDirectory {
    /// Which account on which server a share belongs to.
    public static func owner(serverURL: URL, userId: String) -> String { userId.lowercased() + "@" + serverURL.absoluteString }

    /// What the extension may show: every channel and person, or, with the app lock on (or while it is not known whether it
    /// is), no name at all.
    public init(
        owner: String, lock: LockSettings?, me: ChatMe?, conversations: [ChatConversation], members: [ChatMember]
    ) {
        let locked = lock?.hasPin ?? true
        let channels = conversations.filter { $0.kind == .team }.map {
            Place(destination: .conversation($0.id), name: $0.name, isPerson: false, lastAt: $0.lastMessageAt, isHidden: $0.isHidden)
        }
        let people = ChatPeopleEntry.entries(members: members, conversations: conversations, me: me?.userId).map { entry in
            let shown = entry.conversation.flatMap { $0.isHidden ? nil : $0 }
            return Place(
                destination: shown.map { .conversation($0.id) } ?? .person(entry.member.id), name: entry.member.name, isPerson: true,
                alias: entry.member.username, lastAt: shown?.lastMessageAt)
        }
        self.init(
            owner: owner, isLocked: locked, hasChat: me?.org != nil, maxFileBytes: me?.features.maxAttachmentBytes,
            places: locked ? [] : channels + people)
    }
}

extension PlimailClient: ShareServer {
    public func shareContext() async throws(ShareServerError) -> ShareContext {
        try await sharing {
            let me = try await self.chatMe()
            guard me.org != nil else { return ShareContext(userId: me.userId, hasChat: false, maxFileBytes: 0) }
            let posts = try await self.chatConversations().filter(\.isPostsChannel).map(\.id)
            return ShareContext(
                userId: me.userId, hasChat: true, maxFileBytes: me.features.maxAttachmentBytes, postsChannels: Set(posts))
        }
    }

    public func shareOpenDirect(userId: String) async throws(ShareServerError) -> String {
        try await sharing { try await self.chatOpenDirect(userId: userId).id }
    }

    public func shareNewestSeq(conversationId: String) async throws(ShareServerError) -> String {
        try await sharing { try await self.chatMessages(conversationId: conversationId, limit: 1).messages.last?.seq ?? "0" }
    }

    public func shareUpload(
        conversationId: String, file: URL, name: String, contentType: String, progress: @escaping @Sendable (Double) -> Void
    ) async throws(ShareServerError) -> String {
        try await sharing {
            // Mapped, not read: a large film is not held in memory.
            let data = try Data(contentsOf: file, options: .mappedIfSafe)
            return try await self.chatUpload(
                conversationId: conversationId, filename: name, contentType: contentType, data: data, progress: progress).id
        }
    }

    public func sharePost(
        conversationId: String, text: String, title: String?, attachmentIds: [String]
    ) async throws(ShareServerError) {
        try await sharing {
            _ = try await self.chatSend(conversationId: conversationId, text: text, attachmentIds: attachmentIds, title: title)
        }
    }

    public func shareMessages(conversationId: String, after seq: String) async throws(ShareServerError) -> [ShareSeen]? {
        try await sharing {
            // From the newest page back to `seq`: a server that did not know `after` would answer something else.
            var found: [ShareSeen] = []
            var before: String?
            for _ in 0..<10 {
                let page = try await self.chatMessages(conversationId: conversationId, before: before, limit: 100)
                let newer = page.messages.filter { ChatThread.isAfter($0.seq, seq) }
                found += newer.map(ShareSeen.init)
                guard page.hasMore, newer.count == page.messages.count, let first = page.messages.first else { return found }
                before = first.seq
            }
            return nil
        }
    }

    private func sharing<T: Sendable>(_ call: @Sendable () async throws -> T) async throws(ShareServerError) -> T {
        do { return try await call() } catch { throw ShareServerError(error) }
    }
}

extension ShareSeen {
    init(_ message: ChatMessage) {
        let person = !message.webhook && message.botId == nil && message.webhookId == nil
        self.init(
            authorId: person ? message.authorId : nil, text: message.text, attachmentIds: message.attachments.map(\.id),
            isChanged: message.isDeleted || message.editedAt != nil)
    }
}

extension ShareServerError {
    /// What a failed call says of the request: only an error that comes before anything is sent means that the server has
    /// nothing; every other one leaves the doubt.
    init(_ error: any Error) {
        if let error = error as? ShareServerError {
            self = error
            return
        }
        switch error {
        case PlimailError.unauthorized: self = .signedOut
        case PlimailError.rejected(let reason, _):
            self = reason.hasPrefix("status") ? Int(reason.dropFirst(6)).map(ShareServerError.status) ?? .lost : .lost
        case let refusal as ChatAPIError: self = .status(refusal.status)
        default:
            let unsent: [URLError.Code] = [
                .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .dataNotAllowed,
                .internationalRoamingOff, .callIsActive, .secureConnectionFailed, .serverCertificateUntrusted,
                .serverCertificateHasBadDate, .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot,
            ]
            self = PlimailClient.networkError(error).map { unsent.contains($0.code) } == true ? .offline : .lost
        }
    }
}
