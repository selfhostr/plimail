public import Foundation

/// What the app may do to a folder, as the server decides it (`mail.moveFolder`, `mail.renameFolder`,
/// `mail.deleteFolder`) and as the web column greys it out (`screens/mail/folderMove.ts`): INBOX and the special
/// folders keep their place and their name, so the app and other mail clients find them where they expect.
public enum FolderRules {
    /// A folder that is not INBOX or special: the only ones that can be renamed, moved or deleted.
    public static func isOwn(_ mailbox: Mailbox) -> Bool { mailbox.role == .other }

    /// A folder of advertising, sorted by Plimail or by the mail provider: named Promotions (any case) at the top of
    /// the account, under INBOX on some servers.
    public static func isPromotions(_ mailbox: Mailbox) -> Bool {
        guard mailbox.role == .other else { return false }
        var path = mailbox.path.lowercased()
        if let delimiter = mailbox.delimiter, path.hasPrefix("inbox" + delimiter) { path.removeFirst(5 + delimiter.count) }
        return path == "promotions"
    }

    /// Where a folder comes in the list: the special ones in the order of the mockup, then Promotions, then the others.
    public static func displayRank(_ mailbox: Mailbox) -> Int {
        if isPromotions(mailbox) { return 6 }
        let order: [Mailbox.Role] = [.inbox, .drafts, .sent, .archive, .junk, .trash]
        return order.firstIndex(of: mailbox.role) ?? 7
    }

    /// Whether a mail in the folder `path` is in Junk: by the folder's role, else by its name, as the server tells them
    /// (`SPAM_RULE`). Nil when nothing says: the account's folders are not known yet. Nothing that vouches for a sender is
    /// drawn for a mail in Junk, so nil counts as Junk there.
    public static func isJunk(_ path: String, in list: [Mailbox]?) -> Bool? {
        if path.uppercased() == "INBOX" { return false }
        if list?.contains(where: { $0.path == path && $0.role == .junk }) == true { return true }
        let name = path.split(whereSeparator: { "/.".contains($0) }).last.map { $0.lowercased() } ?? ""
        if ["spam", "junk", "bulk", "indesiderata", "courrier ind"].contains(where: { name.contains($0) }) { return true }
        return list?.contains { $0.path == path } == true ? false : nil
    }

    /// Whether `path` is `of` or inside it.
    public static func isUnder(_ path: String, of: String, delimiter: String?) -> Bool {
        if path == of { return true }
        guard let delimiter, !delimiter.isEmpty else { return false }
        return path.hasPrefix(of + delimiter)
    }

    /// The folder's last level.
    public static func leaf(_ folder: Mailbox) -> String {
        guard let delimiter = folder.delimiter, !delimiter.isEmpty, let cut = folder.path.range(of: delimiter, options: .backwards)
        else { return folder.path }
        return String(folder.path[cut.upperBound...])
    }

    /// INBOX and its delimiter when every other folder sits under INBOX (Courier), else nothing, as the server.
    private static func rootPrefix(_ list: [Mailbox], delimiter: String) -> String {
        guard let inbox = list.first(where: { $0.path.uppercased() == "INBOX" }) else { return "" }
        let others = list.filter { $0.id != inbox.id }
        guard !others.isEmpty else { return "" }
        let prefix = inbox.path + delimiter
        return others.allSatisfy { $0.path.hasPrefix(prefix) } ? prefix : ""
    }

    /// The path `folder` would take under `target` (nil: the top of the account); nil when the server has no hierarchy.
    public static func movedPath(_ list: [Mailbox], _ folder: Mailbox, to target: String?) -> String? {
        guard let delimiter = folder.delimiter, !delimiter.isEmpty else { return target == nil ? folder.path : nil }
        guard let target else { return rootPrefix(list, delimiter: delimiter) + leaf(folder) }
        return target + delimiter + leaf(folder)
    }

    /// The parent the folder has now, as a move target: where "Annuler" takes it back to.
    public static func currentParent(_ list: [Mailbox], _ folder: Mailbox) -> String? {
        guard let delimiter = folder.delimiter, !delimiter.isEmpty,
            let cut = folder.path.range(of: delimiter, options: .backwards)
        else { return nil }
        let parent = String(folder.path[..<cut.lowerBound])
        return parent + delimiter == rootPrefix(list, delimiter: delimiter) ? nil : parent
    }

    public enum Check: Sendable, Equatable {
        case ok, same, protected, intoItself, exists, noHierarchy
    }

    /// Whether `folder` can go under `target`, as the server would answer.
    public static func check(_ list: [Mailbox], _ folder: Mailbox, to target: String?) -> Check {
        let delimiter = folder.delimiter
        if list.contains(where: { isUnder($0.path, of: folder.path, delimiter: delimiter) && !isOwn($0) }) {
            return .protected
        }
        if let target, isUnder(target, of: folder.path, delimiter: delimiter) { return .intoItself }
        guard let next = movedPath(list, folder, to: target) else { return .noHierarchy }
        if next == folder.path { return .same }
        if next.uppercased() == "INBOX" || list.contains(where: { $0.path == next }) { return .exists }
        return .ok
    }

    /// Subfolders at any depth.
    public static func subfolders(_ list: [Mailbox], of folder: Mailbox) -> Int {
        guard let delimiter = folder.delimiter, !delimiter.isEmpty else { return 0 }
        return list.filter { $0.path.hasPrefix(folder.path + delimiter) }.count
    }

    public enum NameError: Sendable, Equatable {
        case empty, tooLong, invalid
    }

    /// The rules of the web's `folderNameError`: a name, at most 255 characters, no control character.
    public static func nameError(_ name: String) -> NameError? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return .empty }
        if trimmed.count > 255 { return .tooLong }
        if trimmed.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }) { return .invalid }
        return nil
    }
}
