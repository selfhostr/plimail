public import Foundation
public import PlimailShare

// What the shares (PlimailShare) take from the app: where they can go, and its session.

extension ShareDirectory {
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
                alias: entry.member.username, lastAt: shown?.lastMessageAt, isExternal: entry.member.isExternal ? true : nil)
        }
        self.init(
            owner: owner, isLocked: locked, hasChat: me?.org != nil, maxFileBytes: me?.features.maxAttachmentBytes,
            places: locked ? [] : channels + people)
    }
}

extension PlimailClient {
    /// The app's session for the shares it sends itself.
    public func shareSession() -> ShareSession? {
        switch store.load() {
        case .deviceToken(let token, _)?: ShareSession(server: serverURL, token: token)
        case .sessionCookie(let value)?: ShareSession(server: serverURL, header: "Cookie", value: "connect.sid=" + value)
        case nil: nil
        }
    }
}
