public import Foundation

/// The copy's folder in the App Group's container: `contacts.json` and the small photos. The app writes it, the extension reads it.
///
/// The files can be read once the phone has been unlocked after a restart, and stay readable while it is locked: iOS asks for the
/// contacts on its own, mostly at night on the charger, and a stricter protection would make each of these readings fail. It is
/// also how iOS keeps the contacts it is given. They are left out of the backups: the server has them.
public final class PhoneContactsStore: @unchecked Sendable {
    public enum Unreadable: Error { case copy }

    /// Nil without a shared container (a build signed without the App Group).
    public let folder: URL?
    private let lock = NSLock()
    private var turn = 0

    public init(folder: URL?) {
        self.folder = folder
    }

    /// The store of the running app or extension: its Info.plist's `PlimailAppGroup`.
    public static func shared() -> PhoneContactsStore {
        let group = (Bundle.main.object(forInfoDictionaryKey: "PlimailAppGroup") as? String ?? "").trimmingCharacters(in: .whitespaces)
        #if canImport(Darwin)
        let container = group.isEmpty ? nil : FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        #else
        let container: URL? = nil
        #endif
        return PhoneContactsStore(folder: container?.appendingPathComponent("PhoneContacts", isDirectory: true))
    }

    public var isAvailable: Bool { folder != nil }

    private var file: URL? { folder?.appendingPathComponent("contacts.json") }
    private var photos: URL? { folder?.appendingPathComponent("photos", isDirectory: true) }

    // MARK: Reading

    /// Nil when there is no copy: there is then no contact to show. A copy that is there and cannot be read throws instead (the
    /// phone was not unlocked since its restart): taken for an empty one, it would empty the phone's Contacts.
    public func load() throws -> PhoneContactsCopy? {
        guard let file else { return nil }
        let data: Data
        do {
            data = try Data(contentsOf: file)
        } catch {
            if !FileManager.default.fileExists(atPath: file.path) { return nil }
            throw Unreadable.copy
        }
        guard let copy = try? JSONDecoder().decode(PhoneContactsCopy.self, from: data),
            copy.version == PhoneContactsCopy.currentVersion
        else { throw Unreadable.copy }
        return copy
    }

    public func photo(_ name: String) -> Data? {
        photos.flatMap { try? Data(contentsOf: $0.appendingPathComponent(name)) }
    }

    // MARK: Writing

    /// A new reading begins: what an earlier one still wants to write is refused from now on.
    public func begin() -> Int {
        lock.withLock {
            turn += 1
            return turn
        }
    }

    /// False when another reading began, or the copy was erased, since `turn` was given.
    public func save(_ copy: PhoneContactsCopy, turn: Int) throws -> Bool {
        try lock.withLock {
            guard turn == self.turn, let file else { return false }
            try prepareFolder()
            try write(try JSONEncoder().encode(copy), to: file)
            removePhotos(except: Set(copy.contacts.values.compactMap(\.photo)))
            return true
        }
    }

    /// The name of the photo's file; the one it has when it is the same picture, so that nothing seems changed.
    public func savePhoto(_ data: Data, replacing old: String?, turn: Int) throws -> String? {
        if let old, photo(old) == data { return old }
        return try lock.withLock {
            guard turn == self.turn, let photos else { return nil }
            try prepareFolder()
            let name = UUID().uuidString + ".jpg"
            try write(data, to: photos.appendingPathComponent(name))
            return name
        }
    }

    /// Everything goes, and nothing under way can bring it back.
    public func erase() {
        lock.withLock {
            turn += 1
            guard let folder else { return }
            try? FileManager.default.removeItem(at: folder)
        }
    }

    private func prepareFolder() throws {
        guard var folder, let photos else { return }
        try FileManager.default.createDirectory(at: photos, withIntermediateDirectories: true)
        #if canImport(Darwin)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        #endif
    }

    private func write(_ data: Data, to url: URL) throws {
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }

    private func removePhotos(except kept: Set<String>) {
        guard let photos, let names = try? FileManager.default.contentsOfDirectory(atPath: photos.path) else { return }
        for name in names where !kept.contains(name) {
            try? FileManager.default.removeItem(at: photos.appendingPathComponent(name))
        }
    }
}
