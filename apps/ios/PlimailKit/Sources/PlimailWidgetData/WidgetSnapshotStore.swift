public import Foundation

/// The snapshot's file in the App Group's container, which the app, the Notification Service Extension and the
/// widgets share. Without the App Group entitlement (a build signed without it) there is no container: nothing is
/// written, and the widgets ask to open Plimail.
public struct WidgetSnapshotStore: Sendable {
    public static let fileName = "widget-snapshot.json"

    /// Nil without a shared container.
    public let fileURL: URL?

    public init(fileURL: URL?) {
        self.fileURL = fileURL
    }

    /// The container of `appGroup` (`group.<bundle id>`).
    public init(appGroup: String?) {
        let group = appGroup?.trimmingCharacters(in: .whitespaces) ?? ""
        #if canImport(Darwin)
        let container = group.isEmpty ? nil : FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        #else
        let container: URL? = nil
        #endif
        self.init(fileURL: container?.appendingPathComponent(Self.fileName))
    }

    /// The store of the running app or extension: its Info.plist's `PlimailAppGroup`.
    public static var main: WidgetSnapshotStore {
        WidgetSnapshotStore(appGroup: Bundle.main.object(forInfoDictionaryKey: "PlimailAppGroup") as? String)
    }

    public var isAvailable: Bool { fileURL != nil }

    /// Nil when nothing was written, or by another version.
    public func load() -> WidgetSnapshot? {
        guard let fileURL, let data = try? Data(contentsOf: fileURL),
            let snapshot = try? JSONDecoder().decode(WidgetSnapshot.self, from: data),
            snapshot.version == WidgetSnapshot.currentVersion
        else { return nil }
        return snapshot
    }

    /// Readable once the phone has been unlocked after a restart: a push and the widgets come while it is locked.
    public func save(_ snapshot: WidgetSnapshot) throws {
        guard let fileURL else { return }
        let data = try JSONEncoder().encode(snapshot)
        #if os(iOS)
        try data.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: fileURL, options: .atomic)
        #endif
    }

    /// On sign-out: the widgets no longer show the account.
    public func clear() {
        guard let fileURL else { return }
        try? FileManager.default.removeItem(at: fileURL)
    }
}
