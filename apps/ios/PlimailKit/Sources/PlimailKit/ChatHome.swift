public import Foundation

// The chat home list as the user arranged it (specs/api/chat.md#mute-and-hide, auth.md `chatOrder`): what is hidden,
// what is muted, the personal order of the groups and of the voice rooms, and the people. Pure, so that it is tested
// without the app.

/// Where a new message notifies the user: `all`, the browsers only (`computer`), the native apps only (`phone`) or
/// nowhere (`off`, sent as `none`: the conversation is muted). An unknown value from a newer server reads as `all`.
public enum ChatNotifications: String, Codable, Sendable, CaseIterable {
    case all, computer, phone
    case off = "none"

    public init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ChatNotifications(rawValue: raw) ?? .all
    }
}

extension ChatConversation {
    /// Off the user's list: it is under « Salons masqués ».
    public var isHidden: Bool { hidden == true }

    /// Muted everywhere (`notifications: none`): its row is grey, with a bell crossed out.
    public var isMuted: Bool { notificationChoice == .off }

    /// What `notifications` is, `all` when the server says nothing.
    public var notificationChoice: ChatNotifications { notifications ?? .all }

    /// Something new in a muted or hidden conversation: the dot of its row.
    public var hasNewWhileQuiet: Bool { (isMuted || isHidden) && (hasNew == true || unread > 0) }

    /// The dot of a channel not opened yet. Once something is unread in it, the count says it.
    public var showsNewChannelDot: Bool {
        guard isNew == true, unread == 0 else { return false }
        return !isMuted && !isHidden
    }

    /// Whether « Marquer comme lu » has something to do: messages to read, a quiet conversation with news, a channel never
    /// opened.
    public var holdsUnread: Bool { unread > 0 || mentioned || hasNew == true || isNew == true }

    /// Whether a read mark up to `seq` says something: something is unread, the message is newer than the mark, or the
    /// channel was never opened.
    public func needsReadMark(upTo seq: String) -> Bool {
        if unread > 0 || isNew == true { return true }
        return ChatThread.isAfter(seq, lastReadSeq)
    }

    /// What the conversation adds to the app's badge. The server already sends 0 for a muted or hidden one; this keeps the
    /// count right whatever it sends (a server that does not know the setting sends neither). The bot channel counts
    /// only its mentions. With `computer` or `phone` the counts stay.
    public var badgeCount: Int {
        if isMuted || isHidden { return 0 }
        return isBotChannel && !mentioned ? 0 : unread
    }

    /// A new message of somebody else in it while it is not open: one more to read, or, muted or hidden, only the dot. A
    /// hidden direct message is shown again by its next message, as the server does; a hidden group stays hidden.
    public mutating func countArrival() {
        if isHidden, kind == .direct { hidden = false }
        if isMuted || isHidden {
            hasNew = true
        } else if !isBotChannel {
            unread += 1
        }
    }

    /// Everything in it was read.
    public mutating func countRead() {
        unread = 0
        mentioned = false
        if hasNew == true { hasNew = false }
        if isNew == true { isNew = false }
    }

    /// The same conversation with a choice applied at once, before the server answers: a conversation turned quiet counts
    /// nothing and says that it holds something new, as the server will.
    public func applying(notifications: ChatNotifications? = nil, hidden: Bool? = nil) -> ChatConversation {
        var next = self
        if let notifications { next.notifications = notifications }
        if let hidden { next.hidden = hidden }
        if next.isMuted || next.isHidden {
            if !(isMuted || isHidden) { next.hasNew = (hasNew == true) || unread > 0 }
            next.unread = 0
            next.mentioned = false
            if next.isNew == true { next.isNew = false }
        }
        return next
    }
}

/// The preference `chatOrder`: the ids of the groups and of the voice rooms in the order the user gave them on the web.
public struct ChatOrder: Equatable, Sendable {
    public var teams: [String]
    public var rooms: [String]

    public init(teams: [String] = [], rooms: [String] = []) {
        self.teams = teams
        self.rooms = rooms
    }

    /// From the JSON of the preferences (the whole object or `chatOrder` itself): anything that is not a list of ids is
    /// left out, duplicates too. Nil or unreadable gives no order.
    public init(preferences data: Data?) {
        guard let data, let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            self.init()
            return
        }
        let value = (root["chatOrder"] as? [String: Any]) ?? root
        self.init(teams: Self.ids(value["teams"]), rooms: Self.ids(value["rooms"]))
    }

    private static func ids(_ value: Any?) -> [String] {
        var seen = Set<String>()
        return (value as? [Any] ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    /// `items` as the user ordered them: the listed ones first, as listed, then the others (a new one) in the order they
    /// came. A listed id that is not there any more is skipped.
    public static func sorted<T: Identifiable>(_ items: [T], by order: [String]) -> [T] where T.ID == String {
        guard !order.isEmpty else { return items }
        var rank: [String: Int] = [:]
        for (index, id) in order.enumerated() where rank[id] == nil { rank[id] = index }
        let listed = items.filter { rank[$0.id] != nil }.sorted { (rank[$0.id] ?? 0) < (rank[$1.id] ?? 0) }
        return listed + items.filter { rank[$0.id] == nil }
    }
}

/// What the home list shows, in order.
public struct ChatHomeList: Equatable, Sendable {
    /// The people: the conversations first, then the others.
    public var people: [ChatPeopleEntry]
    /// The groups that are not hidden, in the user's order.
    public var teams: [ChatConversation]
    /// The voice rooms that are not hidden, in the user's order.
    public var rooms: [ChatRoom]
    /// The conversation the bots share, unless it is hidden: the last of the list.
    public var botChannel: ChatConversation?
    /// The bots that are on: each is a way into `botChannel`.
    public var bots: [ChatBot]
    /// Everything the user hid, under « Salons masqués »: groups, direct messages and rooms.
    public var hiddenConversations: [ChatConversation]
    public var hiddenRooms: [ChatRoom]

    public var hiddenCount: Int { hiddenConversations.count + hiddenRooms.count }

    public init(
        conversations: [ChatConversation], rooms: [ChatRoom], members: [ChatMember], me: String?, order: ChatOrder,
        bots: [ChatBot] = []
    ) {
        let teams = ChatOrder.sorted(conversations.filter { $0.kind == .team }, by: order.teams)
        let ordered = ChatOrder.sorted(rooms, by: order.rooms)
        self.teams = teams.filter { !$0.isHidden && !$0.isBotChannel }
        botChannel = teams.first { !$0.isHidden && $0.isBotChannel }
        self.bots = bots.filter(\.enabled)
        self.rooms = ordered.filter { !$0.hidden }
        hiddenConversations = teams.filter(\.isHidden) + conversations.filter { $0.kind == .direct && $0.isHidden }
        hiddenRooms = ordered.filter(\.hidden)
        people = ChatPeopleEntry.entries(members: members, conversations: conversations, me: me)
    }

    /// What a search finds, in the order of the list: by the name, and the username of a person. What is hidden is found
    /// too, at its place among the others.
    public func matching(_ query: String) -> ChatHomeList {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return self }
        let hit = { (name: String) in name.localizedStandardContains(words) }
        var found = self
        found.people = people.filter { hit($0.member.name) || hit($0.member.username) || hit($0.conversation?.name ?? "") }
        found.teams = (teams + hiddenConversations.filter { $0.kind == .team && !$0.isBotChannel }).filter { hit($0.name) }
        found.rooms = (rooms + hiddenRooms).filter { hit($0.name) }
        // The channel's own name finds every bot.
        if let channel = botChannel, !hit(channel.name) {
            found.bots = bots.filter { hit($0.name) }
            if found.bots.isEmpty { found.botChannel = nil }
        }
        found.hiddenConversations = []
        found.hiddenRooms = []
        return found
    }
}

/// A person of the organisation in the « Personnes » section: with the direct message the user already has with them, or
/// without, in which case it is created at the first message (or the opening), as the web does.
public struct ChatPeopleEntry: Equatable, Sendable, Identifiable {
    public var member: ChatMember
    public var conversation: ChatConversation?
    /// The conversation's id when there is one: a direct message without a known member still has a place.
    public var id: String { conversation?.id ?? member.id }

    public init(member: ChatMember, conversation: ChatConversation? = nil) {
        self.member = member
        self.conversation = conversation
    }

    /// Every visible direct message, first, in the order the conversations come (the most recent first): the member is the
    /// one `members` knows, else the conversation's own `peer`, else a person made of its name, so that a conversation
    /// never disappears (members not loaded yet, offline, the person left, no peer). Then the other members but the user,
    /// by name (a hidden direct message included: it is shown again by the next message). An external user is given every
    /// member by `chat.members`: nothing is filtered here.
    public static func entries(members: [ChatMember], conversations: [ChatConversation], me: String?) -> [ChatPeopleEntry] {
        var byId: [String: ChatMember] = [:]
        for member in members where byId[member.id] == nil { byId[member.id] = member }
        var directs: [String: ChatConversation] = [:]
        for conversation in conversations where conversation.kind == .direct {
            if let peer = conversation.peer?.id, directs[peer] == nil { directs[peer] = conversation }
        }
        var seen = Set<String>()
        var first: [ChatPeopleEntry] = []
        for conversation in conversations where conversation.kind == .direct && !conversation.isHidden {
            let member: ChatMember
            if let peer = conversation.peer {
                seen.insert(peer.id)
                member = byId[peer.id] ?? peer
            } else {
                member = ChatMember(id: "direct-" + conversation.id, username: conversation.name, displayName: conversation.name)
            }
            first.append(ChatPeopleEntry(member: member, conversation: conversation))
        }
        let rest = members.filter { $0.id != me && seen.insert($0.id).inserted }
            .sorted {
                let order = $0.name.localizedStandardCompare($1.name)
                return order == .orderedSame ? $0.username < $1.username : order == .orderedAscending
            }
            .map { ChatPeopleEntry(member: $0, conversation: directs[$0.id]) }
        return first + rest
    }
}
