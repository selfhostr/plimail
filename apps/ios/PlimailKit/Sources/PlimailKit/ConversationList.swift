public import Foundation

/// The conversation a row of the list belongs to (`conversations=true` on `mail.listMessages`): the mails of one
/// conversation come as consecutive rows, each carrying this.
public struct ConversationInfo: Sendable, Hashable, Codable {
    public enum Role: String, Sendable, Hashable, Codable {
        /// A mail of the listed folder: a row as in the flat list.
        case folder
        /// The user's own reply, in a Sent folder, shown as context: never acted on from the list.
        case sent
    }

    /// The thread key.
    public var threadId: String
    /// The mails of the conversation in every folder, drafts left out.
    public var count: Int
    /// The opener's subject.
    public var subject: String?
    public var role: Role
    /// The conversation has more mails of the folder than the page carries.
    public var more: Bool

    public init(threadId: String, count: Int, subject: String?, role: Role, more: Bool = false) {
        self.threadId = threadId
        self.count = count
        self.subject = subject
        self.role = role
        self.more = more
    }
}

extension MessageSummary {
    /// The user's own reply shown with its conversation, for context: not a mail of the list.
    public var isContext: Bool { conversation?.role == .sent }
}

/// A conversation's frame in the list: its header and what a gesture on the header takes.
public struct ConversationFrame: Sendable, Hashable, Identifiable {
    /// The account and the thread key (the app reads one list per account).
    public var id: String
    public var subject: String
    /// How many mails the conversation holds, whatever the list shows of them.
    public var count: Int
    /// Unread mails of the folder.
    public var unread: Int
    /// The ids of the folder's mails of the conversation, hidden ones included, never a sent reply: what the header
    /// selects, archives or deletes.
    public var mailIds: [String]
    /// The conversation has more mails of the folder than the list carries: a gesture on the header would miss some.
    public var partial: Bool
}

/// What a list of conversation rows is drawn as.
public enum ListEntry: Sendable, Hashable, Identifiable {
    /// A mail on its own: a conversation of one mail looks like any other row.
    case mail(MessageSummary)
    /// The top of a frame.
    case head(ConversationFrame)
    /// A mail of a frame; `last` closes it.
    case member(MessageSummary, frame: String, last: Bool)
    /// « Voir les N autres »: the mails a long conversation keeps behind one row.
    case more(frame: String, hidden: Int)

    public var id: String {
        switch self {
        case .mail(let message): message.id
        case .head(let frame): "head:" + frame.id
        case .member(let message, _, _): message.id
        case .more(let frame, _): "more:" + frame
        }
    }

    /// The mail a row stands for; nil for a header and « Voir les N autres ».
    public var message: MessageSummary? {
        switch self {
        case .mail(let message), .member(let message, _, _): message
        case .head, .more: nil
        }
    }
}

public enum ConversationLayout {
    /// Rows of a long conversation shown before « Voir les N autres »; unread and kept ones show as well.
    public static let shownCount = 5

    /// The key of a conversation: the thread, in the account that was read.
    public static func key(_ message: MessageSummary) -> String? {
        message.conversation.map { message.accountId + "|" + $0.threadId }
    }

    /// The list as it is drawn. The rows of one conversation are gathered where its first row is, newest first, and
    /// become a frame (header, one row per mail); a conversation whose only listed mail is one mail stays a plain
    /// row, and one with only sent replies shows nothing. A long conversation shows its 5 newest mails, its unread
    /// ones and `keeping` (the mails already drawn or open, so that a row never folds away under a finger), the rest
    /// sits behind one row unless it would be one mail, or the conversation is in `expanded`.
    public static func build(
        _ rows: [MessageSummary], expanded: Set<String> = [], keeping: Set<String> = []
    ) -> [ListEntry] {
        var runs: [String: [MessageSummary]] = [:]
        var seen = Set<String>()
        let unique = rows.filter { seen.insert($0.id).inserted }
        for row in unique {
            if let key = key(row) { runs[key, default: []].append(row) }
        }
        var entries: [ListEntry] = []
        var done = Set<String>()
        for row in unique {
            guard let key = key(row) else {
                entries.append(.mail(row))
                continue
            }
            guard done.insert(key).inserted, let run = runs[key] else { continue }
            append(run: sorted(run), key: key, to: &entries, expanded: expanded, keeping: keeping)
        }
        return entries
    }

    /// Newest first, a mail without a date last; equal dates keep the order they came in.
    private static func sorted(_ run: [MessageSummary]) -> [MessageSummary] {
        run.enumerated().sorted { a, b in
            let (x, y) = (a.element.date ?? .distantPast, b.element.date ?? .distantPast)
            return x == y ? a.offset < b.offset : x > y
        }.map(\.element)
    }

    private static func append(
        run: [MessageSummary], key: String, to entries: inout [ListEntry], expanded: Set<String>, keeping: Set<String>
    ) {
        let listed = run.filter { !$0.isContext }
        guard let first = listed.first else { return }
        if run.count == 1 {
            entries.append(.mail(first))
            return
        }
        let info = first.conversation
        let partial = listed.contains { $0.conversation?.more == true }
        let frame = ConversationFrame(
            id: key, subject: info?.subject?.trimmed.nilIfEmpty ?? first.subject?.trimmed.nilIfEmpty ?? "",
            count: partial ? max(info?.count ?? 0, run.count) : run.count, unread: listed.filter { !$0.isRead }.count,
            mailIds: listed.map(\.id), partial: partial)
        entries.append(.head(frame))
        let shown =
            expanded.contains(key)
            ? run
            : run.enumerated().filter { $0.offset < shownCount || !$0.element.isRead || keeping.contains($0.element.id) }
                .map(\.element)
        // One hidden row would cost as much room as the row that hides it.
        let all = run.count - shown.count <= 1 ? run : shown
        let hidden = run.count - all.count
        for (n, message) in all.enumerated() {
            entries.append(.member(message, frame: key, last: n == all.count - 1 && hidden == 0))
        }
        if hidden > 0 { entries.append(.more(frame: key, hidden: hidden)) }
    }

    /// The mails a selection can hold: the list's own mails, never a sent reply shown for context.
    public static func selectable(_ rows: [MessageSummary]) -> [MessageSummary] {
        rows.filter { !$0.isContext }
    }

    /// `current` with the `ids` of `before` put back where they were: every row in the order `before` had it, so that
    /// an undo restores a conversation's mails in their places and never splits its frame. Rows `current` has and
    /// `before` never had (a page read meanwhile) follow, in their order.
    public static func restoring(_ ids: Set<String>, from before: [MessageSummary], into current: [MessageSummary])
        -> [MessageSummary]
    {
        let present = Set(current.map(\.id))
        let back = before.filter { ids.contains($0.id) && !present.contains($0.id) }
        guard !back.isEmpty else { return current }
        let keep = present.union(back.map(\.id))
        let known = Set(before.map(\.id))
        return before.filter { keep.contains($0.id) } + current.filter { !known.contains($0.id) }
    }

    /// The mails of a conversation that a gesture on its header takes, by exact id: the folder's mails, those behind
    /// « Voir les N autres » included. Nothing when the list holds more than it carries (`partial`).
    public static func mails(of frame: String, in rows: [MessageSummary]) -> [MessageSummary] {
        selectable(rows.filter { key($0) == frame })
    }
}

extension String {
    fileprivate var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
