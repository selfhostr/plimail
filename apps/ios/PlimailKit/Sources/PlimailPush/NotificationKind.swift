import Foundation

// What tells a mail, a chat and an agenda notification apart: the word in the subtitle, the sound, the thread and the
// category. Shared by the Notification Service Extension (pushes) and the app (the phone's own reminders), so both
// read and sound the same. No UserNotifications here: tested on Linux too.

public enum NotificationKind: String, CaseIterable, Sendable {
    case mail
    case chat
    case calendar

    /// The kind in words, shown as the subtitle. The words are not content: the preview setting does not hide them.
    public var label: String {
        switch self {
        case .mail: String(localized: "Mail", bundle: .module)
        case .chat: String(localized: "Discussion", bundle: .module)
        case .calendar: String(localized: "Agenda", bundle: .module)
        }
    }

    /// The sound file, in the app's bundle (Plimail/Sounds). The system plays it only from the main app bundle or the
    /// app's Library/Sounds, which is where a Notification Service Extension's `UNNotificationSound(named:)` looks too.
    public var soundFile: String {
        switch self {
        case .mail: "notify_mail.wav"
        case .chat: "notify_chat.wav"
        case .calendar: "notify_calendar.wav"
        }
    }

    /// The category identifier: one per kind, never shared.
    public var category: String {
        switch self {
        case .mail: "new_mail"
        case .chat: "chat_message"
        case .calendar: "calendar_reminder"
        }
    }

    /// The thread prefix: one namespace per kind, so iOS never stacks two kinds together.
    public var threadPrefix: String {
        switch self {
        case .mail: "account:"
        case .chat: "chat:"
        case .calendar: "calendar"
        }
    }

    /// What the lock screen shows in place of the text when iOS hides previews. The subtitle is hidden then too, so the kind
    /// is in these words (not `.hiddenPreviewsShowSubtitle`: a chat's subtitle carries the author's name).
    public var hiddenBody: String {
        switch self {
        case .mail: String(localized: "Mail : nouveau message", bundle: .module)
        case .chat: String(localized: "Discussion : nouveau message", bundle: .module)
        case .calendar: String(localized: "Agenda : rappel", bundle: .module)
        }
    }

    /// The subtitle: the kind, then the detail the notification already had there (the author, the count), if any.
    public func subtitle(detail: String = "") -> String {
        let extra = detail.trimmingCharacters(in: .whitespacesAndNewlines)
        return extra.isEmpty ? label : "\(label) · \(extra)"
    }
}
