import Testing

@testable import PlimailKit

@Suite("Folder tree of the menu")
struct FolderTreeTests {
    private func box(
        _ path: String, _ role: Mailbox.Role = .other, unread: Int? = nil, delimiter: String? = "/", name: String? = nil
    ) -> Mailbox {
        let leaf = delimiter.flatMap { path.components(separatedBy: $0).last } ?? path
        return Mailbox(
            id: path, accountId: "a", path: path, name: name ?? leaf, role: role, unreadCount: unread, delimiter: delimiter)
    }

    private func lines(_ tree: FolderTree, open: Set<String> = []) -> [String] {
        tree.rows(open: open).map { "\(String(repeating: "-", count: $0.depth))\($0.node.name)" }
    }

    private var sample: FolderTree {
        FolderTree([
            box("Clients/Durand/Factures/2026", unread: 1),
            box("Zoo"),
            box("Clients", unread: 2),
            box("Clients/Rey", unread: 4),
            box("Clients/Durand"),
            box("Clients/Durand/Factures"),
            box("Sent", .sent),
            box("INBOX", .inbox, unread: 6),
        ])
    }

    @Test("Special folders first, then by name; everything closed")
    func closed() {
        #expect(lines(sample) == ["INBOX", "Sent", "Clients", "Zoo"])
    }

    @Test("Promotions comes after the special folders, out of INBOX when the server keeps it there")
    func promotions() {
        let tree = FolderTree([
            box("Clients"), box("INBOX/Promotions", unread: 3), box("Trash", .trash), box("INBOX", .inbox),
            box("INBOX/Notes"),
        ])
        #expect(lines(tree) == ["INBOX", "Trash", "Promotions", "Clients"])
        #expect(lines(tree, open: ["INBOX"]) == ["INBOX", "-Notes", "Trash", "Promotions", "Clients"])
    }

    @Test("The leaf name at each level, in order")
    func opened() {
        #expect(
            lines(sample, open: ["Clients", "Clients/Durand"]) == [
                "INBOX", "Sent", "Clients", "-Durand", "--Factures", "-Rey", "Zoo",
            ])
    }

    @Test("A closed folder sums its subtree, an open one counts its own")
    func sums() {
        let closed = sample.rows(open: [])
        #expect(closed.first { $0.id == "Clients" }?.badge == 7)
        #expect(closed.first { $0.id == "INBOX" }?.badge == 6)
        let open = sample.rows(open: ["Clients"])
        #expect(open.first { $0.id == "Clients" }?.badge == 2)
        #expect(open.first { $0.id == "Clients/Durand" }?.badge == 1)
    }

    @Test("A level that is no folder still gives a row, without a mailbox")
    func gap() {
        let tree = FolderTree([box("shared/team/Devis", unread: 3)])
        #expect(lines(tree, open: ["shared", "shared/team"]) == ["shared", "-team", "--Devis"])
        #expect(tree.roots.first?.mailbox == nil)
        #expect(tree.roots.first?.unreadBelow == 3)
    }

    @Test("The delimiter is the server's")
    func dot() {
        let tree = FolderTree([box("a.b", delimiter: "."), box("a", delimiter: "."), box("c/d", delimiter: ".")])
        #expect(lines(tree, open: ["a"]) == ["a", "-b", "c/d"])
    }

    @Test("Without a delimiter the list is flat")
    func flat() {
        #expect(lines(FolderTree([box("a/b", delimiter: nil), box("a", delimiter: nil)])) == ["a", "a/b"])
    }

    @Test("Special folders stand at the top, whatever their path")
    func gmail() {
        let tree = FolderTree([
            box("INBOX", .inbox), box("[Gmail]/Sent Mail", .sent), box("[Gmail]/Trash", .trash), box("[Gmail]/Trash/Old"),
        ])
        #expect(lines(tree, open: ["[Gmail]/Trash"]) == ["INBOX", "Sent Mail", "Trash", "-Old"])
    }

    @Test("Everything under INBOX (Courier): INBOX is not a level")
    func courier() {
        let tree = FolderTree([
            box("INBOX", .inbox, delimiter: "."), box("INBOX.Sent", .sent, delimiter: "."),
            box("INBOX.Projets", delimiter: "."), box("INBOX.Projets.Site", delimiter: "."),
        ])
        #expect(lines(tree, open: ["INBOX.Projets"]) == ["INBOX", "Sent", "Projets", "-Site"])
    }

    @Test("Opening a folder closes its siblings, not what is above")
    func siblings() {
        let tree = sample
        var expansion = FolderExpansion()
        expansion.toggle("Clients", accountId: "a", in: tree)
        expansion.toggle("Clients/Durand", accountId: "a", in: tree)
        #expect(expansion.openFolders("a") == ["Clients", "Clients/Durand"])
        let two = FolderTree([box("A"), box("A/x"), box("B"), box("B/y")])
        var other = FolderExpansion()
        other.toggle("A", accountId: "a", in: two)
        other.toggle("B", accountId: "a", in: two)
        #expect(other.openFolders("a") == ["B"])
        other.toggle("B", accountId: "a", in: two)
        #expect(other.openFolders("a").isEmpty)
    }

    @Test("Opening a mailbox closes the others, and their folders are remembered")
    func accounts() {
        var expansion = FolderExpansion()
        expansion.toggle(account: "a")
        expansion.toggle("Clients", accountId: "a", in: sample)
        expansion.toggle(account: "b")
        #expect(!expansion.isOpen(account: "a"))
        expansion.toggle(account: "a")
        #expect(expansion.openFolders("a") == ["Clients"])
        expansion.toggle(account: "a")
        #expect(expansion.account == nil)
    }

    @Test("At arrival the path down to the current folder is open")
    func reveal() {
        var expansion = FolderExpansion()
        expansion.reveal("Clients/Durand/Factures", accountId: "a", in: sample)
        #expect(expansion.account == "a")
        #expect(expansion.openFolders("a") == ["Clients", "Clients/Durand"])
    }

    @Test("400 folders over 5 levels")
    func large() {
        var list: [Mailbox] = []
        for index in 0..<400 {
            let levels = (0...(index % 5)).map { "n\($0)-\(index % (3 + $0 * 7))" }
            list.append(box(levels.joined(separator: "/") + (index % 5 == 4 ? "-\(index)" : ""), unread: 1))
        }
        let tree = FolderTree(list)
        #expect(tree.rows(open: []).count == 3)
    }

    @Test("Deep levels give up indentation rather than the name")
    func indent() {
        #expect(FolderTree.indent(depth: 0, room: 0) == 24)
        #expect(FolderTree.indent(depth: 3, room: 200) == 24)
        #expect(FolderTree.indent(depth: 5, room: 60) == 12)
        #expect(FolderTree.indent(depth: 8, room: -10) == 6)
    }
}
