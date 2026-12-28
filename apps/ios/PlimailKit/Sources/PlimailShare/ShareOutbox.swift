public import Foundation

/// The shares on disk, in the App Group's container. One folder per share, which moves by `rename`, whole or not at all:
///
///     Share/staging/<id>/   the extension writes it here
///     Share/ready/<id>/     finished: the extension moved it here, and no longer touches it
///     Share/claimed/<id>/   being sent, or open in the app's composer
///
/// Moving a folder from `ready` to `claimed` is the claim: of two attempts, one finds nothing to move, and only the one
/// who claimed writes the job. The extension claims only the share it just made, as it commits it, with a lock on it
/// (ShareLease): the app never sees it free. Whoever stops gives it back to `ready`. An extension that died is known by its
/// lock (`takeOver`); an app that died left its claims without one, and puts them back at its next launch (`recover`). In
/// both cases the share keeps what was written of its progress.
public struct ShareOutbox: Sendable {
    public let root: URL

    public init(root: URL) { self.root = root }

    /// In the container of the running app or extension (its Info.plist's `PlimailAppGroup`); nil without the App Group.
    public static var main: ShareOutbox? {
        #if canImport(Darwin)
        let group = (Bundle.main.object(forInfoDictionaryKey: "PlimailAppGroup") as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
        guard !group.isEmpty, let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return nil }
        return ShareOutbox(root: container.appendingPathComponent("Share", isDirectory: true))
        #else
        return nil
        #endif
    }

    private enum Place: String, CaseIterable { case staging, ready, claimed }

    private func folder(_ place: Place) -> URL { root.appendingPathComponent(place.rawValue, isDirectory: true) }
    private func folder(_ place: Place, _ id: UUID) -> URL {
        folder(place).appendingPathComponent(id.uuidString, isDirectory: true)
    }

    private static func fileName(_ index: Int) -> String { "file-\(index)" }

    // MARK: The extension

    /// A new folder to copy the files into.
    public func stage(_ id: UUID) throws {
        try makeFolder(root)
        try makeFolder(folder(.staging, id))
    }

    /// Where the file number `index` of a share being prepared goes.
    public func stagedFile(_ id: UUID, _ index: Int) -> URL { folder(.staging, id).appendingPathComponent(Self.fileName(index)) }

    /// Copies one file into a share being prepared, without reading it into memory, and says its size and its first bytes.
    /// Only a regular file that is not one of Plimail's own and not over `limit`.
    public func stage(_ source: URL, as index: Int, of id: UUID, limit: Int) throws -> (size: Int, head: Data) {
        guard source.isFileURL, !isOwn(source) else { throw ShareCopyError.refused }
        // The size before the copy (a link is not followed), and again on the copy: it is the one that counts.
        guard let size = Self.regularSize(source) else { throw ShareCopyError.refused }
        guard size <= limit else { throw ShareCopyError.tooLarge(limit) }
        let target = stagedFile(id, index)
        try? FileManager.default.removeItem(at: target)
        do { try FileManager.default.copyItem(at: source, to: target) } catch { throw ShareCopyError.unreadable }
        return try inspect(target, limit: limit)
    }

    private func inspect(_ target: URL, limit: Int) throws -> (size: Int, head: Data) {
        guard let size = Self.regularSize(target), size <= limit, let handle = try? FileHandle(forReadingFrom: target) else {
            let large = (Self.regularSize(target) ?? 0) > limit
            try? FileManager.default.removeItem(at: target)
            throw large ? ShareCopyError.tooLarge(limit) : ShareCopyError.unreadable
        }
        defer { try? handle.close() }
        protect(target)
        return (size, (try? handle.read(upToCount: ShareType.headLength)) ?? Data())
    }

    /// Whether `url` is inside this container: another app cannot name one of Plimail's own files.
    func isOwn(_ url: URL) -> Bool {
        let container = root.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path
        let path = url.resolvingSymlinksInPath().standardizedFileURL.path
        return path == container || path.hasPrefix(container + "/")
    }

    /// The share is complete: the app can see it.
    public func commit(_ job: ShareJob) throws {
        let from = folder(.staging, job.id)
        try write(job, in: from)
        // Left by a `commitClaimed` that failed.
        try? FileManager.default.removeItem(at: from.appendingPathComponent(ShareLease.fileName))
        try makeFolder(folder(.ready))
        try FileManager.default.moveItem(at: from, to: folder(.ready, job.id))
    }

    /// The share is complete and the extension sends it itself: claimed as it appears. Nil when it could not be; the share
    /// is then still being prepared.
    public func commitClaimed(_ job: ShareJob) throws -> ShareLease? {
        let from = folder(.staging, job.id)
        try write(job, in: from)
        try makeFolder(folder(.claimed))
        guard let lease = ShareLease.take(in: from) else { return nil }
        try FileManager.default.moveItem(at: from, to: folder(.claimed, job.id))
        return lease
    }

    /// The extension gives its share to the app. The lock file goes while the lock is held and before the move: a claim of
    /// the app's never has one.
    public func release(_ job: ShareJob, _ lease: ShareLease) {
        withExtendedLifetime(lease) {
            try? update(job)
            try? FileManager.default.removeItem(at: folder(.claimed, job.id).appendingPathComponent(ShareLease.fileName))
            giveBack(job.id)
        }
    }

    /// Cancelled before « Envoyer ».
    public func abandon(_ id: UUID) { try? FileManager.default.removeItem(at: folder(.staging, id)) }

    // MARK: The app

    /// The shares waiting, the oldest first. One that cannot be read is of no use to anybody: `clean` removes it with time.
    public func waiting() -> [ShareJob] {
        ids(.ready).compactMap { read(.ready, $0) }.sorted { ($0.createdAt, $0.id.uuidString) < ($1.createdAt, $1.id.uuidString) }
    }

    public var waitingCount: Int { ids(.ready).count + ids(.claimed).count }

    /// Takes a share: nil when somebody has it, when it is gone, or when the phone cannot read it now. Nobody else gets it until `release`.
    public func claim(_ id: UUID) -> ShareJob? {
        // Whatever left a lock file on a free share: a claim without one is never taken for the extension's.
        let stray = folder(.ready, id).appendingPathComponent(ShareLease.fileName)
        try? FileManager.default.removeItem(at: stray)
        guard !FileManager.default.fileExists(atPath: stray.path), (try? makeFolder(folder(.claimed))) != nil,
            (try? FileManager.default.moveItem(at: folder(.ready, id), to: folder(.claimed, id))) != nil
        else { return nil }
        guard let job = read(.claimed, id) else {
            // Damaged, or not readable before the phone is unlocked: `clean` knows its age.
            giveBack(id)
            return nil
        }
        return job
    }

    /// Writes how far a claimed share is.
    public func update(_ job: ShareJob) throws { try write(job, in: folder(.claimed, job.id)) }

    /// Gives a claimed share back, to be tried again.
    public func release(_ job: ShareJob) {
        try? update(job)
        giveBack(job.id)
    }

    /// A claimed share is done, or given up: its files go.
    public func finish(_ id: UUID) { try? FileManager.default.removeItem(at: folder(.claimed, id)) }

    /// Removes a share that waits; false when it is claimed.
    @discardableResult
    public func discard(_ id: UUID) -> Bool {
        guard claim(id) != nil else { return false }
        finish(id)
        return true
    }

    /// Where a waiting share goes, chosen in the app. False when it is claimed or gone.
    @discardableResult
    public func choose(_ destination: ShareJob.Destination, for id: UUID) -> Bool {
        change(id) {
            // Never while its message may be in the other conversation.
            guard $0.attempt == nil else { return }
            $0.destination = destination
            $0.failure = nil
            $0.nextTry = nil
        }
    }

    /// The user asks for another try. After `unsure` they have looked at the conversation: the message is made again from
    /// the start (the files too, an uploaded one goes in one message only).
    @discardableResult
    public func retry(_ id: UUID) -> Bool {
        change(id) {
            if $0.failure == .unsure {
                $0.attempt = nil
                $0.uploadedTo = nil
            }
            $0.failure = nil
            $0.nextTry = nil
        }
    }

    private func change(_ id: UUID, _ edit: (inout ShareJob) -> Void) -> Bool {
        guard var job = claim(id) else { return false }
        edit(&job)
        release(job)
        return true
    }

    /// The file number `index` of a claimed share.
    public func file(_ id: UUID, _ index: Int) -> URL { folder(.claimed, id).appendingPathComponent(Self.fileName(index)) }

    /// The real size of a claimed share's file, nil when it is not there.
    public func size(_ id: UUID, _ index: Int) -> Int? { Self.regularSize(file(id, index)) }

    /// Another form of a file of a claimed share (a HEIC photo made a JPEG).
    public func replace(_ data: Data, at index: Int, of job: inout ShareJob, name: String, contentType: String) throws {
        try data.write(to: file(job.id, index), options: .atomic)
        protect(file(job.id, index))
        job.files[index] = ShareJob.File(name: name, contentType: contentType, size: data.count)
        try update(job)
    }

    /// The shares the extension was sending when it died wait again. True while one is still being sent there.
    @discardableResult
    public func takeOver() -> Bool {
        var busy = false
        for id in ids(.claimed) where hasLock(id) {
            guard let lease = ShareLease.takeOver(in: folder(.claimed, id)) else {
                busy = busy || hasLock(id)
                continue
            }
            withExtendedLifetime(lease) {
                try? FileManager.default.removeItem(at: folder(.claimed, id).appendingPathComponent(ShareLease.fileName))
                giveBack(id)
            }
        }
        return busy
    }

    private func hasLock(_ id: UUID) -> Bool {
        FileManager.default.fileExists(atPath: folder(.claimed, id).appendingPathComponent(ShareLease.fileName).path)
    }

    /// At launch of the app, before it claims anything: what a dead app or a dead extension had claimed waits again.
    public func recover() {
        takeOver()
        for id in ids(.claimed) where !hasLock(id) { giveBack(id) }
    }

    /// From `claimed` to `ready`, which is not there yet when no share ever waited.
    private func giveBack(_ id: UUID) {
        try? makeFolder(folder(.ready))
        try? FileManager.default.moveItem(at: folder(.claimed, id), to: folder(.ready, id))
    }

    /// Erases what is older than a day, and what an extension that died left half written. Says how many shares went. What
    /// a dead extension was sending counts too; what the app has open gets an hour more (an upload may be ending).
    @discardableResult
    public func clean(now: Date) -> Int {
        for id in ids(.staging) where age(folder(.staging, id), now) > 3600 { abandon(id) }
        takeOver()
        var gone = 0
        for (place, grace) in [(Place.ready, 0.0), (.claimed, 3600)] {
            for id in ids(place) where place == .ready || !hasLock(id) {
                // Without its job.json (or before the phone is unlocked), the age of the folder tells.
                let expired =
                    read(place, id).map { $0.isExpired(at: now, grace: grace) }
                    ?? (age(folder(place, id), now) > ShareLimits.lifetime + grace)
                if expired, (try? FileManager.default.removeItem(at: folder(place, id))) != nil { gone += 1 }
            }
        }
        return gone
    }

    /// `owner` signed in: the shares made while nobody was are theirs, those of another account go.
    public func adopt(owner: String) {
        for waiting in waiting() where waiting.owner != owner {
            guard var job = claim(waiting.id) else { continue }
            guard job.owner == nil else { finish(job.id); continue }
            job.owner = owner
            release(job)
        }
    }

    /// The user signed out: nothing shared stays.
    public func removeAll() {
        for place in Place.allCases { try? FileManager.default.removeItem(at: folder(place)) }
    }

    // MARK: Disk

    private func ids(_ place: Place) -> [UUID] {
        ((try? FileManager.default.contentsOfDirectory(atPath: folder(place).path)) ?? []).compactMap(UUID.init(uuidString:))
    }

    private func read(_ place: Place, _ id: UUID) -> ShareJob? {
        guard let data = try? Data(contentsOf: folder(place, id).appendingPathComponent("job.json")),
            let job = try? JSONDecoder().decode(ShareJob.self, from: data), job.version == ShareJob.currentVersion, job.id == id
        else { return nil }
        return job
    }

    private func write(_ job: ShareJob, in folder: URL) throws {
        let url = folder.appendingPathComponent("job.json")
        try JSONEncoder().encode(job).write(to: url, options: .atomic)
        protect(url)
    }

    /// Never in a backup; readable once the phone was unlocked after a restart, so that an upload goes on when it locks.
    private func makeFolder(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        #if os(iOS)
        var folder = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        #endif
    }

    private func protect(_ url: URL) {
        #if os(iOS)
        try? FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #endif
    }

    private func age(_ url: URL, _ now: Date) -> TimeInterval {
        let made = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
        return made.map { now.timeIntervalSince($0) } ?? .infinity
    }

    /// Nil for a folder, a link or anything that is not a plain file.
    static func regularSize(_ url: URL) -> Int? {
        guard let found = try? FileManager.default.attributesOfItem(atPath: url.path),
            found[.type] as? FileAttributeType == .typeRegular
        else { return nil }
        return (found[.size] as? NSNumber)?.intValue
    }
}

public enum ShareCopyError: Error, Equatable, Sendable {
    /// A folder, a link, or a file of Plimail itself.
    case refused
    case tooLarge(Int)
    case unreadable
}
