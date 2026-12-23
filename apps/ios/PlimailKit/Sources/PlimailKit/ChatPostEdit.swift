import Foundation

// Editing a post (specs/api/chat.md#chateditmessage): who may, what the two fields start with, what goes to the server.
// A port of the web's PostEditor (apps/web/src/screens/chat/Posts.tsx), so that both say the same.

public enum ChatPostEdit {
    public static let textLimit = 4000

    public static let failed = "La modification a échoué."
    public static let title = "Modifier le post"
    public static let editReply = "Modifier la réponse"
    public static let content = "Contenu"
    public static let tooLong = "Le message dépasse 4000 caractères."

    /// Only the author, and only a message of a person: never a webhook's, a bot's or a deleted one, and never a manager
    /// for another's.
    public static func mayEdit(_ message: ChatMessage, userId: String?) -> Bool {
        !message.isDeleted && !message.webhook && message.botId == nil && message.authorId != nil && message.authorId == userId
    }

    /// The same for a row of the list.
    public static func mayEdit(_ post: ChatPostSummary, userId: String?) -> Bool {
        !post.deleted && post.webhookId == nil && post.authorId != nil && post.authorId == userId
    }

    /// The title is offered for editing only when the server really names the post (`heading`, which an older server does
    /// not send and which would then ignore or refuse `title`): the text alone is edited otherwise.
    public static func canEditTitle(_ detail: ChatPostDetail) -> Bool { detail.heading != nil }

    /// What the editor holds: the title, and the content under it. `lead` is the first line of the text when that line is
    /// the post's heading (kept in the text while the title is unchanged); `original` is the text as it was.
    public struct Draft: Equatable, Sendable {
        public var title: String
        public var text: String
        public let lead: String
        public let heading: String
        public let original: String
        public let canEditTitle: Bool
        public let hasFiles: Bool
    }

    /// The fields to start from for the open post.
    public static func draft(for detail: ChatPostDetail) -> Draft {
        let post = detail.post
        let editable = canEditTitle(detail)
        let (lead, rest) = (!(post.title ?? "").isEmpty || !editable)
            ? ("", post.text) : ChatPostBody.split(post.text, bodyStart: detail.bodyStart ?? 0)
        return Draft(
            title: editable ? (detail.heading ?? post.title ?? "") : "", text: rest, lead: lead,
            heading: editable ? (detail.heading ?? post.title ?? "") : "", original: post.text, canEditTitle: editable,
            hasFiles: !post.attachments.isEmpty)
    }

    public enum Outcome: Equatable, Sendable {
        /// Nothing differs: close without asking the server.
        case unchanged
        /// Send this text, and the title when it was renamed.
        case send(text: String, title: String?)
        case problem(String)
    }

    private static func trimEnd(_ s: String) -> String {
        var scalars = Array(s.unicodeScalars)
        while let last = scalars.last, last.properties.isWhitespace { scalars.removeLast() }
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars)
        return String(view)
    }

    /// What pressing « Enregistrer » does with the fields, the web's `save`.
    public static func outcome(_ draft: Draft) -> Outcome {
        let content = trimEnd(ChatPostBody.dropBlankLead(draft.text))
        let name = String(draft.title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(ChatPostDraft.titleLimit))
        if draft.canEditTitle, name.isEmpty { return .problem(ChatPostWords.titleRequired) }
        let renamed = draft.canEditTitle && name != draft.heading.trimmingCharacters(in: .whitespacesAndNewlines)
        // The first line taken as the title stays in the text while the title is the same; renamed, it goes.
        let next = (!draft.lead.isEmpty && !renamed) ? trimEnd(draft.lead + content) : content
        if next.isEmpty, !draft.hasFiles { return .problem(ChatPostWords.bodyRequired) }
        if next.utf16.count > textLimit { return .problem(tooLong) }
        if next == draft.original, !renamed { return .unchanged }
        return .send(text: next, title: renamed ? name : nil)
    }
}
