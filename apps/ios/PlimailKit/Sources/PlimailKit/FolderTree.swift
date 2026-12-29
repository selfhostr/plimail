import Foundation

/// An account's folders as the levels of their paths, built once when the list changes: the menu only walks the
/// branches that are open, and the sums of the unread mail are already there.
public struct FolderTree: Sendable, Equatable {
    public struct Node: Sendable, Equatable {
        public let path: String
        /// The last level of the path.
        public let name: String
        /// Nil for a level that holds no mail (`\Noselect`, which the list does not give).
        public let mailbox: Mailbox?
        public fileprivate(set) var children: [Node] = []
        /// The folder's unread mail, and with every folder under it.
        public let unread: Int
        public fileprivate(set) var unreadBelow: Int = 0
    }

    /// A line of the menu.
    public struct Row: Sendable, Equatable, Identifiable {
        public let node: Node
        /// 0 at the top of the account.
        public let depth: Int
        public let isOpen: Bool
        public var id: String { node.path }
        public var hasChildren: Bool { !node.children.isEmpty }
        /// Closed, what waits anywhere inside; open, the folder's own.
        public var badge: Int { isOpen ? node.unread : node.unreadBelow }
    }

    public private(set) var roots: [Node] = []
    /// The path above and the paths beside, of every node.
    private var parents: [String: String] = [:]
    private var siblingPaths: [String: [String]] = [:]

    public init() {}

    /// The special folders stand at the top whatever their path (`[Gmail]/Sent Mail`); the others follow their path,
    /// split at the delimiter the server gives.
    public init(_ list: [Mailbox]) {
        var entries: [String: Entry] = [:]
        for mailbox in list {
            entries[mailbox.path] = Entry(path: mailbox.path, name: Self.name(of: mailbox), mailbox: mailbox)
        }
        // Courier: everything is under INBOX, which then is not a level.
        let delimiter = list.lazy.compactMap(\.delimiter).first(where: { !$0.isEmpty })
        let prefix = delimiter.map { FolderRules.rootPrefix(list, delimiter: $0) } ?? ""
        var children: [String: [String]] = [:]
        var top: [String] = []
        var pending = Array(entries.keys)
        var next = 0
        while next < pending.count {
            let path = pending[next]
            next += 1
            guard let entry = entries[path] else { continue }
            let parent = Self.parent(of: entry, prefix: prefix)
            guard let parent else {
                top.append(path)
                continue
            }
            if entries[parent.path] == nil {
                entries[parent.path] = Entry(path: parent.path, name: parent.name, mailbox: nil, delimiter: parent.delimiter)
                pending.append(parent.path)
            }
            children[parent.path, default: []].append(path)
            parents[path] = parent.path
        }
        roots = build(top, entries: entries, children: children)
    }

    private struct Entry {
        let path: String
        let name: String
        let mailbox: Mailbox?
        let delimiter: String?

        init(path: String, name: String, mailbox: Mailbox?, delimiter: String? = nil) {
            self.path = path
            self.name = name
            self.mailbox = mailbox
            self.delimiter = mailbox?.delimiter ?? delimiter
        }
    }

    private static func name(of mailbox: Mailbox) -> String {
        mailbox.name.isEmpty || mailbox.name == mailbox.path ? FolderRules.leaf(mailbox) : mailbox.name
    }

    /// The level above `entry`, nil at the top.
    private static func parent(of entry: Entry, prefix: String) -> (path: String, name: String, delimiter: String)? {
        if let mailbox = entry.mailbox, mailbox.role != .other { return nil }
        guard let delimiter = entry.delimiter, !delimiter.isEmpty,
            let cut = entry.path.range(of: delimiter, options: .backwards), cut.lowerBound > entry.path.startIndex
        else { return nil }
        let path = String(entry.path[..<cut.lowerBound])
        if path + delimiter == prefix { return nil }
        let above = path.range(of: delimiter, options: .backwards)
        let name = above.map { String(path[$0.upperBound...]) } ?? path
        return (path, name, delimiter)
    }

    /// The order of the menu: the special folders first, then by name.
    private static func precedes(_ a: Entry, _ b: Entry) -> Bool {
        let (first, second) = (rank(a), rank(b))
        if first != second { return first < second }
        return a.name.localizedStandardCompare(b.name) == .orderedAscending
    }

    private static func rank(_ entry: Entry) -> Int {
        switch entry.mailbox?.role ?? .other {
        case .inbox: 0
        case .drafts: 1
        case .sent: 2
        case .archive: 3
        case .junk: 4
        case .trash: 5
        case .other: 6
        }
    }

    private mutating func build(_ paths: [String], entries: [String: Entry], children: [String: [String]]) -> [Node] {
        let sorted = paths.compactMap { entries[$0] }.sorted(by: Self.precedes)
        let beside = sorted.map(\.path)
        var nodes: [Node] = []
        for entry in sorted {
            siblingPaths[entry.path] = beside
            let unread = entry.mailbox?.unreadCount ?? 0
            var node = Node(path: entry.path, name: entry.name, mailbox: entry.mailbox, unread: unread)
            node.children = build(children[entry.path] ?? [], entries: entries, children: children)
            node.unreadBelow = node.children.reduce(unread) { $0 + $1.unreadBelow }
            nodes.append(node)
        }
        return nodes
    }

    /// The levels above `path`, the top one first.
    public func ancestors(of path: String) -> [String] {
        var above: [String] = []
        var current = path
        while let parent = parents[current] {
            above.append(parent)
            current = parent
        }
        return above.reversed()
    }

    /// The paths on the same level under the same folder, `path` included.
    public func siblings(of path: String) -> [String] { siblingPaths[path] ?? [] }

    /// The lines to draw: the top level and what is inside the open folders.
    public func rows(open: Set<String>) -> [Row] {
        var rows: [Row] = []
        Self.append(roots, depth: 0, open: open, to: &rows)
        return rows
    }

    private static func append(_ nodes: [Node], depth: Int, open: Set<String>, to rows: inout [Row]) {
        for node in nodes {
            let isOpen = !node.children.isEmpty && open.contains(node.path)
            rows.append(Row(node: node, depth: depth, isOpen: isOpen))
            if isOpen { append(node.children, depth: depth + 1, open: open, to: &rows) }
        }
    }

    /// The width of one level: 24 points, less when `depth` of them would eat into the `room` left beside the
    /// name, never under 6.
    public static func indent(depth: Int, room: Double) -> Double {
        guard depth > 0 else { return 24 }
        return min(24, max(6, room / Double(depth)))
    }
}

/// What is open in the folder menu: one mailbox at a time, and in each the folders opened, one per level.
public struct FolderExpansion: Sendable, Equatable {
    public private(set) var account: String?
    private var folders: [String: Set<String>] = [:]

    public init() {}

    public func isOpen(account id: String) -> Bool { account == id }

    public func openFolders(_ accountId: String) -> Set<String> { folders[accountId] ?? [] }

    /// Opening a mailbox closes the one that was open.
    public mutating func toggle(account id: String) {
        account = account == id ? nil : id
    }

    public mutating func open(account id: String) {
        account = id
    }

    /// Opening a folder closes those beside it; what was open inside them is kept for their next opening.
    public mutating func toggle(_ path: String, accountId: String, in tree: FolderTree) {
        var open = openFolders(accountId)
        if open.remove(path) == nil {
            open.subtract(tree.siblings(of: path))
            open.insert(path)
        }
        folders[accountId] = open
    }

    /// Opens the mailbox and the folders above `path`, so that it is on screen.
    public mutating func reveal(_ path: String, accountId: String, in tree: FolderTree) {
        account = accountId
        var open = openFolders(accountId)
        for above in tree.ancestors(of: path) {
            open.subtract(tree.siblings(of: above))
            open.insert(above)
        }
        folders[accountId] = open
    }
}
