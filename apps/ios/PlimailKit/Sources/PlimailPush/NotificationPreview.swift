public import Foundation

/// What a new-mail notification shows (Réglages › Notifications › Aperçu des notifications). Chosen per phone, kept
/// in the App Group's defaults so that the Notification Service Extension reads it at each push. The app's own PIN
/// changes nothing here: iOS's "Afficher les aperçus" (always, when unlocked, never) is the lock screen's privacy.
public enum NotificationPreview: String, CaseIterable, Sendable {
    /// The sender, the subject and the start of the text.
    case full
    /// The sender only.
    case sender
    /// "Nouveau message", nothing of the mail.
    case hidden

    public static let defaultsKey = "notificationPreview"
    public static let standard = NotificationPreview.full

    /// Whether the instance puts the sender, the subject and the start of the text into the push
    /// (`push.registerDevice`'s `previews`). They travel encrypted for this phone only; with `.sender` the
    /// extension leaves the subject and the text out. With `.hidden` none of it leaves the server.
    public var asksServerForPreviews: Bool { self != .hidden }

    /// The choice kept in `defaults`; the standard one (`.full`) when there is none or it is unknown.
    public static func load(from defaults: UserDefaults?) -> NotificationPreview {
        defaults?.string(forKey: defaultsKey).flatMap(NotificationPreview.init(rawValue:)) ?? standard
    }

    public func save(to defaults: UserDefaults?) {
        defaults?.set(rawValue, forKey: Self.defaultsKey)
    }

    /// The defaults the app and its extensions share: those of the App Group (`group.<bundle id>`), nil without one.
    public static func sharedDefaults(appGroup: String?) -> UserDefaults? {
        let group = appGroup?.trimmingCharacters(in: .whitespaces) ?? ""
        return group.isEmpty ? nil : UserDefaults(suiteName: group)
    }

    /// The shared defaults of the running app or extension: its Info.plist's `PlimailAppGroup`.
    public static var mainDefaults: UserDefaults? {
        sharedDefaults(appGroup: Bundle.main.object(forInfoDictionaryKey: "PlimailAppGroup") as? String)
    }
}
