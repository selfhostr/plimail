public import Foundation

#if canImport(CryptoKit)
import CryptoKit
#endif

/// The copy the phone keeps of a message being written, with its files, so that neither a lost network nor the end of the app
/// loses it, and of one whose send is not over, with what is known of it (`SendKey`): opened again, it cannot go twice.
/// The same rules as Android's (`LocalDraftStore.kt`). The app writes no encrypted message: it has none to keep.
public struct LocalDraft: Sendable, Codable, Identifiable {
    /// A file of the message: its bytes are beside it, under its id.
    public struct File: Sendable, Codable, Equatable {
        public var id: UUID
        public var name: String
        public var type: String
    }

    public var id: String
    public var at: Date
    public var draft: Draft
    /// What stands in the recipient fields and is not an address yet: À, Cc, Cci.
    public var typed: [String]
    /// The store writes them (`put`).
    public internal(set) var files: [File] = []
    /// The files there was no room for on the phone.
    public internal(set) var unkept: [String] = []
    public var missed: MissedFiles
    public var sendKey: SendKey
    /// The server's draft holds all of it.
    public var isSaved = false
    /// Its composer was closed: it is offered, not opened by itself.
    public var isAside = false
    /// The held send it is the copy of: asked about before anything is shown.
    public var pendingId: String?

    public init(
        id: String, at: Date = .now, draft: Draft = Draft(), typed: [String] = ["", "", ""], missed: MissedFiles = MissedFiles(),
        sendKey: SendKey = SendKey(), isSaved: Bool = false, isAside: Bool = false, pendingId: String? = nil
    ) {
        self.id = id
        self.at = at
        self.draft = draft
        self.typed = typed
        self.missed = missed
        self.sendKey = sendKey
        self.isSaved = isSaved
        self.isAside = isAside
        self.pendingId = pendingId
    }

    /// What is said of it when it is there again; nil when it is only the message as it was left.
    public var doubt: String? {
        guard sendKey.mayHaveLeft else { return nil }
        return sendKey.isForLater ? HeldSend.unknownScheduled.text : HeldSend.unknown.text
    }

    public static let notSent = Translated(
        fr: "Ce message n'est pas parti : il est gardé sur cet iPhone.", en: "This message has not been sent: it is kept on this iPhone.",
        de: "Diese Nachricht wurde nicht gesendet: Sie wird auf diesem iPhone aufbewahrt.",
        it: "Questo messaggio non è partito: è conservato su questo iPhone.")

    public static let putAside = Translated(
        fr: "Message gardé sur cet iPhone", en: "Message kept on this iPhone", de: "Nachricht auf diesem iPhone aufbewahrt",
        it: "Messaggio conservato su questo iPhone")

    public static let changedElsewhere = Translated(
        fr: "Le brouillon du serveur a été modifié ou supprimé ailleurs. Voici la version de cet iPhone.",
        en: "The draft on the server was changed or deleted elsewhere. This is the version of this iPhone.",
        de: "Der Entwurf auf dem Server wurde anderswo geändert oder gelöscht. Dies ist die Version dieses iPhones.",
        it: "La bozza sul server è stata modificata o eliminata altrove. Questa è la versione di questo iPhone.")

    public static let newerElsewhere = Translated(
        fr: "Ce brouillon a été modifié ailleurs. Voici la version la plus récente ; celle de cet iPhone est gardée.",
        en: "This draft was changed elsewhere. This is the latest version; the one of this iPhone is kept.",
        de: "Dieser Entwurf wurde anderswo geändert. Dies ist die neueste Version; die dieses iPhones bleibt erhalten.",
        it: "Questa bozza è stata modificata altrove. Questa è la versione più recente; quella di questo iPhone è conservata.")

    public static let noRoom = Translated(
        fr: "L'iPhone manque de place : ce message ne sera pas gardé si l'app se ferme.",
        en: "The iPhone is short of space: this message will not be kept if the app closes.",
        de: "Auf dem iPhone fehlt Speicherplatz: Diese Nachricht bleibt nicht erhalten, wenn die App geschlossen wird.",
        it: "Sull'iPhone manca spazio: questo messaggio non sarà conservato se l'app si chiude.")

    public static let tooMany = Translated(
        fr: "Trop de messages gardés sur ce téléphone : terminez-en ou abandonnez-en un.",
        en: "Too many messages kept on this phone: finish or discard one.",
        de: "Zu viele Nachrichten auf diesem Telefon aufbewahrt: Schließen Sie eine ab oder verwerfen Sie eine.",
        it: "Troppi messaggi conservati su questo telefono: completane o abbandonane uno.")

    public static let notHere = Translated(
        fr: "Ce message n'est plus sur cet iPhone. S'il avait été enregistré, il est dans Brouillons.",
        en: "This message is no longer on this iPhone. If it had been saved, it is in Drafts.",
        de: "Diese Nachricht ist nicht mehr auf diesem iPhone. Falls sie gespeichert wurde, liegt sie in den Entwürfen.",
        it: "Questo messaggio non è più su questo iPhone. Se era stato salvato, è nelle Bozze.")

    /// The list of the kept messages.
    public static let listTitle = Translated(
        fr: "Messages gardés", en: "Kept messages", de: "Aufbewahrte Nachrichten", it: "Messaggi conservati")
    public static func seeAll(_ count: Int) -> Translated {
        Translated(fr: "Tout voir (\(count))", en: "See all (\(count))", de: "Alle ansehen (\(count))", it: "Vedi tutti (\(count))")
    }

    /// The server's Drafts have it whole: without this copy, nothing is lost and nothing can go twice.
    var isExpendable: Bool {
        isSaved && draft.saved != nil && pendingId == nil && !sendKey.mayHaveLeft && files.isEmpty && unkept.isEmpty && missed.isEmpty
            && typed.allSatisfy(\.isEmpty) && draft.priority == .normal && !draft.readReceipt && !draft.signatureOff
    }

    static func lost(_ names: [String]) -> Translated {
        let list = names.joined(separator: ", ")
        return Translated(
            fr: "L'iPhone n'a pas pu garder : \(list). À joindre à nouveau.", en: "The iPhone could not keep: \(list). Please attach again.",
            de: "Das iPhone konnte nicht aufbewahren: \(list). Bitte erneut anhängen.",
            it: "L'iPhone non ha potuto conservare: \(list). Da allegare di nuovo.")
    }
}

/// The `LocalDraft`s of one user on one server, one folder each:
///
///     <root>/<user and server>/<message>/message.json
///     <root>/<user and server>/<message>/<file>.bin      never rewritten
///
/// Written whole or not at all: a kill or a full disk leaves the copy of before. Out of the backups. Readable from the first
/// unlock of the phone on, not only while it is unlocked: the answer to a send can come once it is locked again, and what it
/// says must not be lost. Nothing is deleted in silence: past the limits, or the age, only a copy the server's Drafts hold whole
/// goes; otherwise the message being written is kept all the same, and the app says that there are too many. A sign-out or a refused session erases everything (`purge`), and a store opened before writes
/// nothing after it; neither does a message that is over (`drop`) come back by a late write.
///
/// The calls are carried out in the order they are made.
public final class LocalDraftStore: @unchecked Sendable {
    public struct Limits: Sendable {
        public var messages = 10
        /// Everything but the files.
        public var textBytes = 4 << 20
        /// All the messages of the user, their files included.
        public var totalBytes = 100 << 20
        public var life: TimeInterval = 30 * 86_400

        public init() {}
    }

    public enum Kept: Sendable, Equatable {
        case whole
        /// Whole, but past the limits, and no other could go.
        case crowded
        /// Not kept: past the limits, and it is not the one being written (`onlyWithRoom`).
        case full
        case withoutFiles([String])
        case nothing

        public var isWhole: Bool { self == .whole || self == .crowded }
    }

    let directory: URL
    private let root: URL
    private let limits: Limits
    private let generation: Int
    private let queue = DispatchQueue(label: "plimail.local-drafts", qos: .userInitiated)
    /// Those that are over; read and written on `queue` only.
    private var over: Set<String> = []

    public init(root: URL, serverURL: URL, userId: String, limits: Limits = Limits()) {
        directory = root.appendingPathComponent(MailCache.key("\(serverURL.absoluteString)|\(userId)"), isDirectory: true)
        self.root = root
        self.limits = limits
        generation = Self.purges.count(root)
    }

    // MARK: Writing

    /// Keeps `draft` with `files` in place of its copy of before. `mustReplace`: that copy must not outlive this moment (the
    /// message is about to be sent under another key), so without room it goes first. `onlyWithRoom`: nobody is writing it, past
    /// the limits it is not kept.
    public func put(
        _ draft: LocalDraft, files: [OutgoingMessage.File], mustReplace: Bool = false, onlyWithRoom: Bool = false,
        then: @escaping @Sendable (Kept) -> Void = { _ in }
    ) {
        queue.async { [self] in
            var kept = Kept.nothing
            if !over.contains(draft.id) { alone { kept = write(draft, files, mustReplace, onlyWithRoom) } }
            then(kept)
        }
    }

    /// Changes what is said of a kept message; nothing when it is not there.
    public func update(_ id: String, _ change: @escaping @Sendable (inout LocalDraft) -> Void) {
        queue.async { [self] in
            guard var draft = read(id) else { return }
            change(&draft)
            alone { _ = save(draft) }
        }
    }

    /// There is nothing left to keep of it, but its composer goes on.
    public func erase(_ id: String) {
        queue.async { [self] in alone { remove(folder(id)) } }
    }

    /// It is over: sent, scheduled, deleted, or in the server's drafts.
    public func drop(_ id: String) {
        queue.async { [self] in
            over.insert(id)
            alone { remove(folder(id)) }
        }
    }

    // MARK: Scheduled mails taken back

    private var takenURL: URL { directory.appendingPathComponent("taken-back.json", isDirectory: false) }

    /// Those turned back into a draft on this phone lately: « Rétablir » would send both versions. The server restores for ten
    /// minutes; an hour covers a clock that is wrong.
    public func takenBack() async -> Set<String> {
        await withCheckedContinuation { continuation in queue.async { [self] in continuation.resume(returning: Set(taken().keys)) } }
    }

    /// `isTaken` false: the server refused, it is as it was.
    public func setTakenBack(_ id: String, _ isTaken: Bool) {
        queue.async { [self] in
            alone {
                var all = taken()
                all[id] = isTaken ? .now : nil
                guard makeFolder(nil), let data = try? JSONEncoder().encode(all) else { return }
                _ = Self.write(data, to: takenURL)
            }
        }
    }

    private func taken() -> [String: Date] {
        guard let data = try? Data(contentsOf: takenURL), let all = try? JSONDecoder().decode([String: Date].self, from: data) else { return [:] }
        return all.filter { abs($0.value.timeIntervalSinceNow) < 3_600 }
    }

    // MARK: Reading

    /// The newest first. Those older than the limit go when the server has them whole.
    public func all() async -> [LocalDraft] {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                let limit = Date.now.addingTimeInterval(-limits.life)
                var kept: [LocalDraft] = []
                for id in ids() {
                    if let draft = read(id) {
                        if draft.at < limit, draft.isExpendable { alone { remove(folder(id)) } } else { kept.append(draft) }
                    } else if (changed(folder(id)) ?? .now) < limit, !FileManager.default.fileExists(atPath: text(id).path) {
                        // Files alone, and for as long: a kill before its first writing.
                        alone { remove(folder(id)) }
                    }
                }
                continuation.resume(returning: kept.sorted { $0.at > $1.at })
            }
        }
    }

    public func draft(_ id: String) async -> LocalDraft? {
        await withCheckedContinuation { continuation in queue.async { [self] in continuation.resume(returning: read(id)) } }
    }

    /// The files of a kept message. `lost`: said when some are not there.
    public func files(of draft: LocalDraft) async -> (files: [OutgoingMessage.File], missed: MissedFiles, lost: String?) {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                var files: [OutgoingMessage.File] = []
                var names = draft.unkept
                for kept in draft.files {
                    guard let data = try? Data(contentsOf: file(kept.id, of: draft.id)) else {
                        names.append(kept.name)
                        continue
                    }
                    var next = OutgoingMessage.File(filename: kept.name, contentType: kept.type, data: data)
                    next.id = kept.id
                    files.append(next)
                }
                var missed = draft.missed
                for name in names { missed.miss(name) }
                continuation.resume(returning: (files, missed, names.isEmpty ? nil : LocalDraft.lost(names).text))
            }
        }
    }

    /// Forgets every user's messages.
    public static func purge(root: URL) {
        purges.run(root, closing: true) { try? FileManager.default.removeItem(at: root) }
    }

    // MARK: Files (on `queue`)

    private static let purges = MailCache.Purges()

    private func alone(_ body: () -> Void) { Self.purges.run(root, ifStill: generation, body) }

    private func folder(_ id: String) -> URL { directory.appendingPathComponent(id, isDirectory: true) }
    private func text(_ id: String) -> URL { folder(id).appendingPathComponent("message.json", isDirectory: false) }
    private func file(_ file: UUID, of id: String) -> URL { folder(id).appendingPathComponent("\(file.uuidString).bin", isDirectory: false) }

    private func ids() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).filter { UUID(uuidString: $0) != nil }
    }

    private func read(_ id: String) -> LocalDraft? {
        guard let data = try? Data(contentsOf: text(id)), let draft = Self.decoded(data), draft.id == id else { return nil }
        return draft
    }

    /// Written by an earlier version of the app, it can lack a field: that one is as in a new message.
    static func decoded(_ data: Data) -> LocalDraft? {
        guard let kept = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let blank = try? JSONEncoder().encode(LocalDraft(id: "")),
            var whole = try? JSONSerialization.jsonObject(with: blank) as? [String: Any]
        else { return nil }
        let draft = (whole["draft"] as? [String: Any] ?? [:]).merging(kept["draft"] as? [String: Any] ?? [:]) { $1 }
        whole.merge(kept) { $1 }
        whole["draft"] = draft
        guard let filled = try? JSONSerialization.data(withJSONObject: whole) else { return nil }
        return try? JSONDecoder().decode(LocalDraft.self, from: filled)
    }

    private func write(_ draft: LocalDraft, _ files: [OutgoingMessage.File], _ mustReplace: Bool, _ onlyWithRoom: Bool) -> Kept {
        guard UUID(uuidString: draft.id) != nil else { return .nothing }
        let hasRoom = makeRoom(for: draft.id, bytes: files.reduce(0) { $0 + $1.data.count })
        if !hasRoom, onlyWithRoom { return .full }
        guard makeFolder(draft.id) else { return .nothing }
        var next = draft
        next.files = []
        next.unkept = []
        for file in files {
            let url = self.file(file.id, of: draft.id)
            if FileManager.default.fileExists(atPath: url.path) || Self.write(file.data, to: url) {
                next.files.append(LocalDraft.File(id: file.id, name: file.filename, type: file.contentType))
            } else {
                next.unkept.append(file.filename)
            }
        }
        var isWritten = save(next)
        if !isWritten, mustReplace {
            try? FileManager.default.removeItem(at: text(draft.id))
            isWritten = save(next)
        }
        sweep(draft.id)
        guard isWritten else { return .nothing }
        guard next.unkept.isEmpty else { return .withoutFiles(next.unkept) }
        return hasRoom ? .whole : .crowded
    }

    /// The text of `draft`; its files are there already. A quote too large is left out: it is fetched again.
    private func save(_ draft: LocalDraft) -> Bool {
        guard var data = try? JSONEncoder().encode(draft) else { return false }
        if data.count > limits.textBytes, draft.draft.sourceId != nil, draft.draft.quoteResolved {
            var smaller = draft
            smaller.draft.quotedBodyHtml = nil
            smaller.draft.quoteResolved = false
            smaller.draft.onlyParts = draft.draft.forwarded.filter { $0.contentId == nil }.map(\.id)
            smaller.draft.forwarded = []
            data = (try? JSONEncoder().encode(smaller)) ?? data
        }
        guard data.count <= limits.textBytes else { return false }
        return Self.write(data, to: text(draft.id))
    }

    /// The files the text on the disk does not name; the whole folder when there is no text.
    private func sweep(_ id: String) {
        guard FileManager.default.fileExists(atPath: text(id).path) else { return remove(folder(id)) }
        guard let draft = read(id) else { return }
        let named = Set(draft.files.map { "\($0.id.uuidString).bin" })
        for name in (try? FileManager.default.contentsOfDirectory(atPath: folder(id).path)) ?? [] where name.hasSuffix(".bin") && !named.contains(name) {
            remove(folder(id).appendingPathComponent(name, isDirectory: false))
        }
    }

    /// Whether `id`, with `bytes` of files, is within the limits, once the oldest copies the server has whole are gone.
    private func makeRoom(for id: String, bytes size: Int) -> Bool {
        var others = ids().filter { $0 != id }
        var total = size + others.reduce(0) { $0 + bytes(folder($1)) }
        let fits = { others.count < self.limits.messages && total <= self.limits.totalBytes }
        if fits() { return true }
        let expendable = others.compactMap { read($0) }.filter(\.isExpendable).sorted { $0.at < $1.at }
        for old in expendable {
            total -= bytes(folder(old.id))
            remove(folder(old.id))
            others.removeAll { $0 == old.id }
            if fits() { return true }
        }
        return false
    }

    private func bytes(_ folder: URL) -> Int {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey])) ?? []
        return files.reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0) }
    }

    private func changed(_ url: URL) -> Date? {
        (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
    }

    private func remove(_ url: URL) { try? FileManager.default.removeItem(at: url) }

    private static func write(_ data: Data, to url: URL) -> Bool {
        do {
            #if os(iOS)
            try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            #else
            try data.write(to: url, options: [.atomic])
            #endif
            return true
        } catch {
            return false
        }
    }

    /// The folder of a message, or that of the user.
    private func makeFolder(_ id: String?) -> Bool {
        let manager = FileManager.default
        #if os(iOS)
        let attributes: [FileAttributeKey: Any]? = [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        #else
        let attributes: [FileAttributeKey: Any]? = nil
        #endif
        do {
            if !manager.fileExists(atPath: root.path) {
                try manager.createDirectory(at: root, withIntermediateDirectories: true, attributes: attributes)
            }
            #if os(iOS)
            // Looked at each time: a first attempt cut short must not leave the folder in the backups.
            var excluded = root
            excluded.removeAllCachedResourceValues()
            if try excluded.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup != true {
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try excluded.setResourceValues(values)
            }
            #endif
            try manager.createDirectory(at: id.map(folder) ?? directory, withIntermediateDirectories: true, attributes: attributes)
            return true
        } catch {
            return false
        }
    }
}

/// The SHA-256 of a file, in base64.
enum Fingerprint {
    static func of(_ data: Data) -> String {
        #if canImport(CryptoKit)
        Data(CryptoKit.SHA256.hash(data: data)).base64EncodedString()
        #else
        Data(SHA256.hash([UInt8](data))).base64EncodedString()
        #endif
    }
}

// MARK: The phone's copy and the server's draft

/// What becomes of a kept message once the server was asked. A draft is never changed in place there: each save is another uid.
public enum LocalDraftStanding: Sendable, Equatable {
    /// The phone's copy goes on, and replaces that draft at its next save (nil: as a new draft). `isElsewhere`: the server's was
    /// changed or deleted by something else.
    case phone(DraftPointer?, isElsewhere: Bool)
    /// A newer one was written elsewhere.
    case newer(Draft)
    /// Sent or deleted elsewhere, with nothing here that the server did not have.
    case over
}

extension LocalDraft {
    /// Clocks that differ by less say nothing; so does a draft saved a moment ago and not in the server's list yet.
    static let clocksApart: TimeInterval = 120
}

extension PlimailClient {
    /// `kept` against what the server has now: Android's rules (`ComposeViewModel.standing`). One that may have left is always
    /// shown again, with its doubt: only the user can tell.
    public func standing(of kept: LocalDraft, now: Date = .now) async throws -> LocalDraftStanding {
        let ref = kept.draft.saved
        var isThere: Bool?
        if let ref {
            isThere = try await hasDraft(ref)
            if isThere == true { return .phone(ref, isElsewhere: false) }
        }
        if !kept.sendKey.mayHaveLeft, let source = kept.draft.sourceId, kept.draft.kind == .reply || kept.draft.kind == .replyAll,
            let there = try await replyDraft(messageId: source)
        {
            if there.pointer == ref { return .phone(ref, isElsewhere: false) }
            async let detail = message(id: there.id)
            async let body = body(messageId: there.id)
            let (found, content) = try await (detail, body)
            // Encrypted, or without a uid: not this app's to open or to replace.
            if case .compose(let draft) = Draft.opening(found, body: content) {
                // This phone's own save, whose answer it did not live to read.
                let mine = kept.draft.body.trimmingCharacters(in: .whitespacesAndNewlines)
                if !mine.isEmpty, draft.subject == kept.draft.subject, draft.body.hasPrefix(mine) { return .phone(there.pointer, isElsewhere: false) }
                if kept.isSaved { return .newer(draft) }
                if let date = found.date, date > kept.at.addingTimeInterval(LocalDraft.clocksApart) { return .newer(draft) }
            }
            return .phone(nil, isElsewhere: ref != nil)
        }
        guard let ref else { return .phone(nil, isElsewhere: false) }
        // Not known, or saved a moment ago: taken for there.
        if isThere == nil || now.timeIntervalSince(kept.at) < LocalDraft.clocksApart { return .phone(ref, isElsewhere: false) }
        if kept.sendKey.mayHaveLeft { return .phone(nil, isElsewhere: false) }
        return kept.isSaved ? .over : .phone(nil, isElsewhere: true)
    }

    /// Whether the saved draft is still there; nil when the first page of its folder does not tell.
    func hasDraft(_ ref: DraftPointer) async throws -> Bool? {
        try await signedIn {
            let query = Operations.MailListMessages.Input.Query(accountId: ref.accountId, folder: ref.folder, limit: 100)
            switch try await client.mailListMessages(query: query) {
            case .ok(let ok):
                guard let list = try ok.body.json.value2 else { return nil }
                if list.messages.contains(where: { $0.uid == String(ref.uid) }) { return true }
                return list.nextCursor == nil ? false : nil
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The draft that answers a message, on whatever device it was written (`mailSend.getReplyDraft`).
    func replyDraft(messageId: String) async throws -> (id: String, pointer: DraftPointer)? {
        let (status, data) = try await rawJSON(
            .get, "/api/mail/messages/\(Self.queryEscape(messageId))/reply-draft", operation: "mailSend_getReplyDraft")
        // Not a mail of the inbox: it has none.
        if status == 404 { return nil }
        guard status == 200, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw PlimailError.rejected("status\(status)", message: nil)
        }
        guard let row = json["draft"] as? [String: Any], let id = row["id"] as? String, let folder = row["folder"] as? String,
            let account = row["account_id"] as? String, let uid = (row["uid"] as? String).flatMap(Int.init) ?? row["uid"] as? Int
        else { return nil }
        return (id, DraftPointer(uid: uid, folder: folder, accountId: account))
    }
}
