import Foundation

/// A webhook of a team, as far as the app needs it: which ones the user made.
public struct ChatWebhook: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var mine: Bool

    public init(id: String, name: String, mine: Bool = false) {
        self.id = id
        self.name = name
        self.mine = mine
    }

    private enum CodingKeys: String, CodingKey { case id, name, mine }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        mine = try c.decodeIfPresent(Bool.self, forKey: .mine) ?? false
    }
}

/// What the confirmation of a delete says (the web's words), or nil when the message cannot be deleted by the user.
public enum ChatDeletePrompt: Equatable, Sendable {
    /// A message of an ordinary channel.
    case message
    /// A post of a posts channel; the author's own, or a webhook's for the person who made it.
    case post
    /// A post that a manager deletes: its live replies go with it.
    case postWithReplies(Int)
    /// A reply of a posts channel.
    case reply

    public var title: String {
        switch self {
        case .message: String(localized: "Supprimer ce message ?", bundle: .module)
        case .post, .postWithReplies: String(localized: "Supprimer ce post ?", bundle: .module)
        case .reply: String(localized: "Supprimer cette réponse ?", bundle: .module)
        }
    }

    public var text: String {
        switch self {
        case .message: String(localized: "Supprimer ce message pour tout le monde ?", bundle: .module)
        case .post: String(localized: "Le post sera marqué « supprimé » pour tout le monde. Les réponses des autres restent. Cette action est définitive.", bundle: .module)
        case .postWithReplies(let n):
            n <= 0
                ? String(localized: "Le post sera supprimé pour tout le monde. Cette action est définitive.", bundle: .module)
                : String(localized: "Le post et ses \(n) réponses seront supprimés pour tout le monde. Cette action est définitive.", bundle: .module)
        case .reply: String(localized: "La réponse sera marquée « supprimée » pour tout le monde. Cette action est définitive.", bundle: .module)
        }
    }
}

/// Who may delete which message: what the server decides (`chat.deleteMessage`), asked in advance so that the menu only
/// offers what will work. The server stays the judge: a refusal is shown as an error.
public enum ChatDeleteRights {
    /// Whether the webhooks of `conversation` have to be read: only a team that is not the bot channel, for someone who
    /// manages it not (a manager needs no list), and only where a webhook's message can be on screen.
    public static func needsWebhooks(
        conversation: ChatConversation, userId: String?, isAdmin: Bool, messages: [ChatMessage]
    ) -> Bool {
        guard conversation.kind == .team, !conversation.isBotChannel,
            !conversation.canBeManaged(by: userId, isAdmin: isAdmin)
        else { return false }
        return conversation.isPostsChannel || messages.contains { $0.webhook }
    }

    /// The confirmation to show for deleting `message`, nil when the user may not delete it. `mineWebhooks` holds the ids
    /// of the webhooks the user made; `loadedReplies` the replies of the post that are on the phone (a post's count).
    public static func prompt(
        for message: ChatMessage, in conversation: ChatConversation, userId: String?, isAdmin: Bool,
        mineWebhooks: Set<String>, loadedReplies: Int
    ) -> ChatDeletePrompt? {
        guard !message.isDeleted else { return nil }
        let manager = conversation.canBeManaged(by: userId, isAdmin: isAdmin)
        let inPosts = conversation.kind == .team && !conversation.isBotChannel && conversation.isPostsChannel
        let allowed: Bool
        if message.webhook {
            // A webhook's message: teams only, never the bot channel; a manager, or the person who made the webhook.
            guard conversation.kind == .team, !conversation.isBotChannel else { return nil }
            allowed = manager || message.webhookId.map(mineWebhooks.contains) == true
        } else {
            let author = message.authorId != nil && message.authorId == userId
            // A manager may also delete anyone's post or reply, in a posts channel only.
            allowed = author || (inPosts && manager)
        }
        guard allowed else { return nil }
        guard inPosts else { return .message }
        if message.parentId != nil { return .reply }
        return manager ? .postWithReplies(loadedReplies) : .post
    }
}
