public import Foundation

/// The phone's own copy of the contacts, with what changed since when. The app writes it after each reading of the server; the
/// extension answers iOS from it.
///
/// Every reading that changes something takes the next `revision`, and each contact remembers the one it last changed at. A
/// position in the copy (`Position`) is then enough to tell iOS what is new, changed and gone since it last asked.
public struct PhoneContactsCopy: Codable, Sendable, Equatable {
    public static let currentVersion = 1
    /// Deleted contacts remembered: past it, an iOS that was away for that long reads everything again.
    static let deletedLimit = 5000

    struct Entry: Codable, Sendable, Equatable {
        var contact: PhoneContact
        var book: String
        var version: String
        /// The addresses, the birthday and the photo of this version were read.
        var detailed: Bool
        var revision: Int
        /// What iOS knows it by: the server's id, or for a contact with a photo another one at each change. iOS 26.2 stops the
        /// extension when a contact it already has comes with another photo (`CNPropertyNotFetchedException`), and every later
        /// reading with it: such a contact is taken away and given anew, never updated.
        var phoneId: String
    }

    public private(set) var version = PhoneContactsCopy.currentVersion
    /// The server and the user it belongs to.
    public let owner: String
    /// Another value for each new copy: a position in one that was erased means nothing in the next.
    let epoch: String
    public private(set) var revision = 0
    public private(set) var books: [PhoneBook] = []
    private(set) var entries: [String: Entry] = [:]
    private(set) var deleted: [String: Int] = [:]
    /// Deletions up to this revision are forgotten.
    private(set) var forgotten = 0

    public init(owner: String, epoch: String = UUID().uuidString) {
        self.owner = owner
        self.epoch = epoch
    }

    public var contacts: [String: PhoneContact] { entries.mapValues(\.contact) }

    /// What is in the copy, in one word: another one means there is something to tell iOS.
    public var state: String { "\(epoch):\(revision)" }

    // MARK: Writing

    /// The books as the server has them now. `lists`: what was read of the ones shown; a book that could not be read is absent
    /// from it and named in `unread`, and keeps what it had. Every other book leaves the copy.
    public mutating func update(books: [PhoneBook], lists: [String: [PhoneContactItem]], unread: Set<String>) {
        self.books = books
        var wanted: [(id: String, entry: Entry)] = []
        for book in books {
            if let list = lists[book.id] {
                for item in list where !item.contact.isEmpty { wanted.append((item.id, entry(for: item, in: book.id))) }
            } else if unread.contains(book.id) {
                let kept = entries.filter { $0.value.book == book.id }.sorted { $0.key < $1.key }
                for (id, entry) in kept { wanted.append((id, entry)) }
            }
        }
        let doubles = Self.doubles(wanted.map { ($0.id, $0.entry.contact) })
        var next: [String: Entry] = [:]
        for (id, entry) in wanted where !doubles.contains(id) && next[id] == nil { next[id] = entry }
        replace(with: next)
    }

    /// The books that are no longer shown leave at once, before the server is asked anything.
    public mutating func keepOnly(books shown: (String) -> Bool) {
        replace(with: entries.filter { shown($0.value.book) })
    }

    /// The contacts whose details are still to be read, with the book and the version they are asked for.
    public func waitingForDetails() -> [(id: String, book: String, version: String)] {
        entries.filter { !$0.value.detailed }.sorted { $0.key < $1.key }
            .map { ($0.key, $0.value.book, $0.value.version) }
    }

    /// `photo`: the name of the file the photo was written to. A contact that changed or went meanwhile is left alone.
    public mutating func setDetails(
        _ found: [(id: String, version: String, details: PhoneContactDetails, photo: String?)]
    ) {
        var next = entries
        for item in found {
            guard var entry = next[item.id], entry.version == item.version else { continue }
            entry.contact.addresses = item.details.addresses
            entry.contact.birthday = item.details.birthday
            entry.contact.photo = item.photo
            entry.detailed = true
            next[item.id] = entry
        }
        replace(with: next)
    }

    /// The row of a list, with the details already known: a contact that changed keeps the ones it had until they are read again.
    private func entry(for item: PhoneContactItem, in book: String) -> Entry {
        var contact = item.contact
        let old = entries[item.id]
        if let old {
            contact.addresses = old.contact.addresses
            contact.birthday = old.contact.birthday
            contact.photo = old.contact.photo
        }
        return Entry(
            contact: contact, book: book, version: item.version, detailed: old?.detailed == true && old?.version == item.version,
            revision: 0, phoneId: old?.phoneId ?? item.id)
    }

    private mutating func replace(with next: [String: Entry]) {
        var next = next
        let coming = revision + 1
        var changed = false
        for (id, entry) in next {
            if let old = entries[id], old.contact == entry.contact {
                next[id]?.revision = old.revision
            } else {
                let phoneId = entry.contact.photo == nil ? id : "\(id)#\(coming)"
                if let old = entries[id], old.phoneId != phoneId { deleted[old.phoneId] = coming }
                next[id]?.revision = coming
                next[id]?.phoneId = phoneId
                deleted[phoneId] = nil
                changed = true
            }
        }
        for (id, old) in entries where next[id] == nil {
            deleted[old.phoneId] = coming
            changed = true
        }
        entries = next
        guard changed else { return }
        revision = coming
        forgetOldDeletions()
    }

    private mutating func forgetOldDeletions() {
        guard deleted.count > Self.deletedLimit else { return }
        let revisions = deleted.values.sorted(by: >)
        forgotten = revisions[Self.deletedLimit]
        let limit = forgotten
        deleted = deleted.filter { $0.value > limit }
    }

    // MARK: The same person in two books

    /// The contacts that add nothing to another one of the same name: the same person kept in two address books shows once. Two
    /// people who only share a name have different numbers or addresses, and both stay.
    static func doubles(_ contacts: [(id: String, contact: PhoneContact)]) -> Set<String> {
        struct Known {
            let id: String
            let emails: Set<String>
            let phones: Set<String>
            let organization: String

            func covers(_ other: Known) -> Bool {
                emails.isSuperset(of: other.emails) && phones.isSuperset(of: other.phones)
                    && (other.organization.isEmpty || other.organization == organization)
            }
        }
        var byName: [String: [Known]] = [:]
        var found: Set<String> = []
        for (id, contact) in contacts {
            let name = fold(contact.fullName)
            guard !name.isEmpty else { continue }
            let one = Known(
                id: id, emails: Set(contact.emails.map { $0.value.lowercased() }),
                phones: Set(contact.phones.map { $0.value.filter { $0.isNumber || $0 == "+" } }),
                organization: fold(contact.organization))
            var others = byName[name] ?? []
            if others.contains(where: { $0.covers(one) }) {
                found.insert(id)
                continue
            }
            for other in others where one.covers(other) { found.insert(other.id) }
            others.removeAll { one.covers($0) }
            others.append(one)
            byName[name] = others
        }
        return found
    }

    private static func fold(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).trimmingCharacters(in: .whitespaces)
    }
}

// MARK: Reading, for iOS

extension PhoneContactsCopy {
    /// Where iOS is in the copy. It keeps these bytes and gives them back.
    struct Position: Codable, Equatable {
        var epoch: String
        var revision: Int
        /// Within the revision, the last contact already given; nil: all of it was.
        var after: String?

        var data: Data {
            let encoder = JSONEncoder()
            encoder.outputFormatting = .sortedKeys
            return (try? encoder.encode(self)) ?? Data(epoch.utf8)
        }

        init(epoch: String, revision: Int, after: String? = nil) {
            self.epoch = epoch
            self.revision = revision
            self.after = after
        }

        init?(_ data: Data) {
            guard let position = try? JSONDecoder().decode(Position.self, from: data) else { return nil }
            self = position
        }
    }

    /// iOS holds a position this copy does not know: it must read everything again.
    public struct Expired: Error, Equatable {}

    public struct Page: Sendable {
        public var contacts: [(id: String, contact: PhoneContact)]
        public var marker: Data
        public var more: Bool
    }

    public struct Changes: Sendable {
        public var updated: [(id: String, contact: PhoneContact)]
        public var deleted: [String]
        public var marker: Data
        public var more: Bool
    }

    /// Every contact, page after page. `marker`: nil for the first page, then the one the first page gave. A copy written in
    /// between is `Expired`: the places have moved, and going on could miss a contact.
    public func page(marker: Data?, offset: Int, count: Int) throws -> Page {
        let now = Position(epoch: epoch, revision: revision)
        if let marker, Position(marker) != now { throw Expired() }
        let all = entries.values.sorted { $0.phoneId < $1.phoneId }
        let start = min(max(offset, 0), all.count)
        let end = min(start + max(count, 1), all.count)
        let contacts = all[start..<end].map { ($0.phoneId, $0.contact) }
        return Page(contacts: contacts, marker: marker ?? now.data, more: end < all.count)
    }

    /// What changed since `marker`, oldest first.
    public func changes(since marker: Data, count: Int) throws -> Changes {
        guard let from = Position(marker), from.epoch == epoch, from.revision <= revision else { throw Expired() }
        // Deletions it has not been told of may be among the forgotten ones.
        if from.revision < forgotten || (from.revision == forgotten && from.after != nil) { throw Expired() }
        var waiting: [(revision: Int, id: String, contact: PhoneContact?)] = []
        for entry in entries.values where Self.follows(entry.revision, entry.phoneId, from) {
            waiting.append((entry.revision, entry.phoneId, entry.contact))
        }
        for (id, revision) in deleted where Self.follows(revision, id, from) { waiting.append((revision, id, nil)) }
        waiting.sort { ($0.revision, $0.id) < ($1.revision, $1.id) }
        let batch = waiting.prefix(max(count, 1))
        let more = batch.count < waiting.count
        var changes = Changes(updated: [], deleted: [], marker: Position(epoch: epoch, revision: revision).data, more: more)
        for (_, id, contact) in batch {
            if let contact { changes.updated.append((id, contact)) } else { changes.deleted.append(id) }
        }
        if more, let last = batch.last {
            changes.marker = Position(epoch: epoch, revision: last.revision, after: last.id).data
        }
        return changes
    }

    private static func follows(_ revision: Int, _ id: String, _ position: Position) -> Bool {
        if revision != position.revision { return revision > position.revision }
        guard let after = position.after else { return false }
        return id > after
    }
}
