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

    // MARK: What is not asked for again

    /// Empty files next to the attachments: what did not fit, or was too big for the network of the time, is not asked for
    /// at every pass. They live in the message's own folder, so they go with it.

    /// An attachment that was left out (no room, or taken out for a newer one).
    public func skipAttachment(messageId: String, part: String, date: Date?) {
        write(encoded: Data(), to: marker(messageId, Self.key(part) + ".skip"), protection: .unlessOpen, modified: date)
    }

    public func isSkipped(messageId: String, part: String) -> Bool {
        FileManager.default.fileExists(atPath: marker(messageId, Self.key(part) + ".skip").path)
    }

    /// The server said this message is not for downloading ahead (`X-Prefetch: never`).
    public func skipMessage(id: String, date: Date?) {
        write(encoded: Data(), to: marker(id, "message.skip"), protection: .unlessOpen, modified: date)
    }

    public func isMessageSkipped(id: String) -> Bool {
        FileManager.default.fileExists(atPath: marker(id, "message.skip").path)
    }

    /// Every attachment this network wants was seen to (kept, left out, or too big for it): the next pass need not read the
    /// message again. Done on an unmetered network counts for a metered one, not the other way round.
    public func markAttachmentsDone(id: String, metered: Bool, date: Date?) {
        write(encoded: Data(), to: marker(id, metered ? "done-metered" : "done"), protection: .unlessOpen, modified: date)
    }

    public func attachmentsDone(id: String, metered: Bool) -> Bool {
        let manager = FileManager.default
        return manager.fileExists(atPath: marker(id, "done").path)
            || (metered && manager.fileExists(atPath: marker(id, "done-metered").path))
    }

    private func marker(_ messageId: String, _ name: String) -> URL {
        file("attachments").appendingPathComponent(Self.key(messageId), isDirectory: true)
            .appendingPathComponent(name, isDirectory: false)
    }

    /// Room for `bytes` more under `limit`, decided before downloading: when the cache is full, attachments of OLDER
    /// messages than `date` go (the oldest first) and are marked left out, so that they are not downloaded again.
    /// False, with nothing removed, when even that would not make room.
    public func makeRoom(for bytes: Int, newerThan date: Date?, limit: Int) -> Bool {
        let used = usage()
        guard used + bytes > limit else { return true }
        let candidates = Self.files(under: file("attachments"))
            .filter { $0.url.pathExtension == "bin" && $0.date < (date ?? .distantFuture) }
            .sorted { $0.date < $1.date }
        var freed = 0
        var chosen: [Item] = []
        for item in candidates where used - freed + bytes > limit {
            chosen.append(item)
            freed += item.size
        }
        guard used - freed + bytes <= limit else { return false }
        for item in chosen {
            remove(item.url)
            write(
                encoded: Data(), to: item.url.deletingPathExtension().appendingPathExtension("skip"), protection: .unlessOpen,
                modified: item.date)
        }
        return true
    }

    // MARK: Search without a server

    /// The search of the kept mail, for when the server does not answer: sender, subject and text, every word of the query
    /// in at least one of them. Newest first. `accountId` and `folder` narrow it as the server's search would.
    public func searchKept(_ text: String, accountId: String? = nil, folder: String? = nil, limit: Int = 50) -> [MessageSummary] {
        let words = Self.folded(text).split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return [] }
        var found: [(MessageSummary, Date)] = []
        var seen = Set<String>()
        let sources = keptFolders().flatMap { (try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: nil)) ?? [] }
            + ((try? FileManager.default.contentsOfDirectory(at: file("bodies"), includingPropertiesForKeys: nil)) ?? [])
        for url in sources where url.pathExtension == "json" && url.lastPathComponent != "index.json" {
            guard let opened = Self.read(OpenedMessage.self, from: url), seen.insert(opened.detail.id).inserted else { continue }
            let detail = opened.detail
            if let accountId, detail.accountId != accountId { continue }
            if let folder, detail.folder != folder { continue }
            let haystack = [
                detail.subject, detail.from?.name, detail.from?.email, opened.body.plainText,
            ].compactMap { $0.map(Self.folded) }.joined(separator: "\n")
            guard words.allSatisfy({ haystack.contains($0) }) else { continue }
            let summary = MessageSummary(
                id: detail.id, accountId: detail.accountId, subject: detail.subject, fromName: detail.from?.name,
                fromEmail: detail.from?.email, date: detail.date, snippet: Self.snippet(opened.body), isRead: detail.isRead,
                isStarred: detail.isStarred, hasAttachments: !(opened.body.attachments.isEmpty), to: detail.to,
                labels: detail.labels, replyMarks: detail.replyMarks, folder: detail.folder)
            found.append((summary, detail.date ?? .distantPast))
        }
        return found.sorted { $0.1 > $1.1 }.prefix(limit).map(\.0)
    }

    /// Without case or accents, so that "reservation" finds "Réservation" and "Zurich" finds "Zürich".
    static func folded(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }

    private static func snippet(_ body: MessageBody) -> String? {
        body.plainText.map { String($0.prefix(140)).replacingOccurrences(of: "\n", with: " ") }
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
        let attachments = Self.files(under: file("attachments")).filter { $0.url.pathExtension == "bin" }.count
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
            Self.files(under: file("attachments")).filter { $0.url.pathExtension == "bin" },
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
