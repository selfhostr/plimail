public import Foundation

/// Mail downloaded ahead of any opening (`OfflineKeeper`), and its attachments, in the cache's own folder:
///
///     kept/<account|folder>/<message>.json            a message as it was opened (`OpenedMessage`)
///     kept/<account|folder>/<message>.starred.json    the same for a starred one, which never expires
///     attachments/<message>/<part>.bin                an attachment as the server sent it
///
/// The shape serves a phone that is locked: a background download can create files (`completeUnlessOpen`) but not read
/// any, so nothing here needs an index. What a file is (folder, starred) is in its path, and its age, which decides what
/// goes first, is its modification date, set to the message's own date.
extension MailCache {
    public struct KeptTotals: Sendable, Equatable {
        public var messages: Int
        public var attachments: Int
        public var bytes: Int
    }

    // MARK: Messages

    /// Keeps a message ahead of its opening. Nothing changes on the server: a download never marks anything read.
    public func keep(_ detail: MessageDetail, body: MessageBody, folder: String, starred: Bool) {
        let kept = OpenedMessage(detail: detail, body: body)
        guard let data = try? JSONEncoder().encode(kept), data.count <= Self.keptBodyBytes else { return }
        let other = keptURL(id: detail.id, accountId: detail.accountId, folder: folder, starred: !starred)
        remove(other)
        write(
            encoded: data, to: keptURL(id: detail.id, accountId: detail.accountId, folder: folder, starred: starred),
            protection: .unlessOpen, modified: detail.date)
    }

    public func hasKept(id: String, accountId: String, folder: String) -> Bool {
        let manager = FileManager.default
        return [false, true].contains {
            manager.fileExists(atPath: keptURL(id: id, accountId: accountId, folder: folder, starred: $0).path)
        }
    }

    /// The folder's kept messages, as the names of their files: what a list refresh compares with.
    func keptNames(accountId: String, folder: String) -> [URL] {
        let directory = keptDirectory(accountId: accountId, folder: folder)
        return (try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: [.contentModificationDateKey], options: [])) ?? []
    }

    /// A list refresh showed `present` for the folder, down to `reached` (the oldest date the pages read): a kept message
    /// newer than that and not in the list was deleted or moved, here or elsewhere, and goes with its attachments.
    /// Returns how many went.
    @discardableResult
    public func dropGone(accountId: String, folder: String, present: Set<String>, reached: Date) -> Int {
        let here = Set(present.map { Self.key($0) })
        var gone = 0
        for url in keptNames(accountId: accountId, folder: folder) {
            let name = url.lastPathComponent.replacingOccurrences(of: ".starred.json", with: "").replacingOccurrences(of: ".json", with: "")
            let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
            guard !here.contains(name), let date, date >= reached else { continue }
            remove(url)
            remove(file("attachments").appendingPathComponent(name, isDirectory: true))
            gone += 1
        }
        return gone
    }

    /// Mail kept ahead and older than `cutoff` goes, except the starred. (What the user opened is the 200 latest.)
    @discardableResult
    public func expireKept(before cutoff: Date) -> Int {
        var gone = 0
        for folder in keptFolders() {
            for url in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
                guard !url.lastPathComponent.hasSuffix(".starred.json") else { continue }
                let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
                guard let date, date < cutoff else { continue }
                let name = url.deletingPathExtension().lastPathComponent
                remove(url)
                remove(file("attachments").appendingPathComponent(name, isDirectory: true))
                gone += 1
            }
        }
        return gone
    }

    // MARK: Attachments

    /// Keeps an attachment of a kept message. The message's date is its age for the trimming.
    public func keepAttachment(_ data: Data, messageId: String, part: String, date: Date?) {
        write(encoded: data, to: attachmentURL(messageId, part), protection: .unlessOpen, modified: date)
    }

    public func keptAttachment(messageId: String, part: String) -> Data? {
        try? Data(contentsOf: attachmentURL(messageId, part))
    }

    public func hasAttachment(messageId: String, part: String) -> Bool {
        FileManager.default.fileExists(atPath: attachmentURL(messageId, part).path)
    }

    // MARK: Size

    /// The bytes the cache takes on disk.
    public func usage() -> Int {
        Self.size(of: directory)
    }

    public func totals() -> KeptTotals {
        var messages = 0
        for folder in keptFolders() {
            messages += ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).count
        }
        let attachments = Self.files(under: file("attachments")).count
        return KeptTotals(messages: messages, attachments: attachments, bytes: usage())
    }

    /// Brings the cache under `limit` bytes: the attachments go first, the oldest message's first, then the messages
    /// kept ahead, then what was opened, oldest first. Returns the bytes freed.
    @discardableResult
    public func trim(to limit: Int) -> Int {
        var total = usage()
        let start = total
        guard total > limit else { return 0 }
        let tiers = [
            Self.files(under: file("attachments")),
            keptFolders().flatMap { Self.files(under: $0) },
            Self.files(under: file("bodies")).filter { $0.url.lastPathComponent != "index.json" },
        ]
        for tier in tiers {
            for item in tier.sorted(by: { $0.date < $1.date }) {
                guard total > limit else { break }
                remove(item.url)
                total -= item.size
            }
        }
        return start - max(total, 0)
    }

    // MARK: Paths

    /// A message of 8 MB or more is not kept ahead: its body is read when it is opened.
    static let keptBodyBytes = 8_000_000

    private func keptDirectory(accountId: String, folder: String) -> URL {
        file("kept").appendingPathComponent(Self.key("\(accountId)|\(folder)"), isDirectory: true)
    }

    func keptURL(id: String, accountId: String, folder: String, starred: Bool) -> URL {
        keptDirectory(accountId: accountId, folder: folder)
            .appendingPathComponent(Self.key(id) + (starred ? ".starred.json" : ".json"), isDirectory: false)
    }

    private func attachmentURL(_ messageId: String, _ part: String) -> URL {
        file("attachments").appendingPathComponent(Self.key(messageId), isDirectory: true)
            .appendingPathComponent(Self.key(part) + ".bin", isDirectory: false)
    }

    private func keptFolders() -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: file("kept"), includingPropertiesForKeys: nil)) ?? []
    }

    func keptFile(id: String) -> URL? {
        let name = Self.key(id)
        for folder in keptFolders() {
            for suffix in [".json", ".starred.json"] {
                let url = folder.appendingPathComponent(name + suffix)
                if FileManager.default.fileExists(atPath: url.path) { return url }
            }
        }
        return nil
    }

    private struct Item {
        var url: URL
        var size: Int
        var date: Date
    }

    private static func files(under directory: URL) -> [Item] {
        guard
            let walker = FileManager.default.enumerator(
                at: directory, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey])
        else { return [] }
        var found: [Item] = []
        for case let url as URL in walker {
            guard let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey]),
                values.isRegularFile == true
            else { continue }
            found.append(Item(url: url, size: values.fileSize ?? 0, date: values.contentModificationDate ?? .distantPast))
        }
        return found
    }

    private static func size(of directory: URL) -> Int {
        files(under: directory).reduce(0) { $0 + $1.size }
    }
}
