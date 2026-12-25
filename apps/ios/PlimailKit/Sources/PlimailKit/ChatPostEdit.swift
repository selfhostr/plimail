import Foundation

// Editing a post (specs/api/chat.md#chateditmessage): who may, what the two fields start with, what goes to the server.
// A port of the web's PostEditor (apps/web/src/screens/chat/Posts.tsx), so that both say the same.

public enum ChatPostEdit {
    public static let textLimit = 4000

    public static let failed = String(localized: "La modification a échoué.", bundle: .module)
    public static let title = String(localized: "Modifier le post", bundle: .module)
    public static let editReply = String(localized: "Modifier la réponse", bundle: .module)
    public static let content = String(localized: "Contenu", bundle: .module)
    public static let tooLong = String(localized: "Le message dépasse 4000 caractères.", bundle: .module)

    /// Who may edit what: the contract's `mayEditChatMessage` (packages/contract/src/chatRights.ts), word for word.
    /// The author, anywhere (never as a webhook's); in a posts channel every member for any post, a webhook's or a bot's
    /// included, an external person excepted; a reply of a post: its author and the administrators of the organisation.
    /// A deleted message is edited by nobody.
    public static func mayEdit(_ message: ChatMessage, viewer: ChatEditViewer, inPostsChannel: Bool) -> Bool {
        guard !message.isDeleted else { return false }
        return ChatEditRights.may(
            authorId: message.authorId, webhook: message.webhook, isReply: message.parentId != nil, viewer: viewer,
            inPostsChannel: inPostsChannel)
    }

    /// The same for a row of the list (a post, never a reply).
    public static func mayEdit(_ post: ChatPostSummary, viewer: ChatEditViewer, inPostsChannel: Bool) -> Bool {
        guard !post.deleted else { return false }
        return ChatEditRights.may(
            authorId: post.authorId, webhook: post.webhookId != nil, isReply: false, viewer: viewer, inPostsChannel: inPostsChannel)
    }

    /// What the editor opened, sent back as `expectedEditedAt`: the server refuses the save when the post changed since.
    public static func opened(_ message: ChatMessage) -> ChatEditStamp {
        message.editedStamp.map(ChatEditStamp.at) ?? .never
    }

    public static let conflict = String(localized: "Quelqu’un a modifié ce post entre-temps. Votre texte est gardé : enregistrez pour le remplacer.", bundle: .module)
    public static let seeCurrent = String(localized: "Voir la version actuelle", bundle: .module)
    public static let current = String(localized: "Version actuelle", bundle: .module)

    /// What a refused save is: the post changed meanwhile (the typed text stays, a second save replaces), or any failure.
    public static func isConflict(_ error: any Error) -> Bool { (error as? ChatAPIError)?.code == "chat_edit_conflict" }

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
        /// The edit stamp the editor opened, for `expectedEditedAt`.
        public let opened: ChatEditStamp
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
            hasFiles: !post.attachments.isEmpty, opened: opened(post))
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

/// Who edits: the user, whether they administer the organisation, whether they are an external person.
public struct ChatEditViewer: Equatable, Sendable {
    public var userId: String?
    public var orgAdmin: Bool
    public var external: Bool

    public init(userId: String?, orgAdmin: Bool = false, external: Bool = false) {
        self.userId = userId
        self.orgAdmin = orgAdmin
        self.external = external
    }
}

public enum ChatEditRights {
    /// `mayEditChatMessage`, with the author compared without regard to case as the contract does.
    public static func may(
        authorId: String?, webhook: Bool, isReply: Bool, viewer: ChatEditViewer, inPostsChannel: Bool
    ) -> Bool {
        if !webhook, let authorId, let me = viewer.userId, authorId.lowercased() == me.lowercased() { return true }
        if !inPostsChannel || viewer.external { return false }
        return isReply ? viewer.orgAdmin : true
    }
}

/// The `editedAt` an editor opened: `never` is sent as `null`, `at` as the text the server wrote.
public enum ChatEditStamp: Equatable, Sendable {
    case never
    case at(String)
}
