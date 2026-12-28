import Foundation
import PlimailPush
import PlimailWidgetData
import UserNotifications

/// Runs for each push of the relay (`mutable-content`): decrypts the instance's ciphertext with this install's keys
/// (in the App Group's Keychain) and shows the sender, the subject and the start of the text, as far as the user's
/// choice goes (Réglages › Notifications, in the App Group's defaults), grouped by mail account, with "Marquer comme
/// lu". Whatever fails, the generic "Nouveau message" shows: never the relay's placeholder, never nothing.
final class NotificationService: UNNotificationServiceExtension {
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        self.contentHandler = contentHandler
        self.content = content
        // The user's choice holds for every kind.
        let preview = NotificationPreview.load(from: NotificationPreview.mainDefaults)
        switch PushReceiver.decrypted(userInfo: request.content.userInfo, keys: PushKeyStore.main.load()) {
        case .calendarReminder(let reminder):
            // Before the generic fallback: a reminder is never "Nouveau message".
            deliver(reminder: CalendarReminderNotification(reminder, preview: preview, time: { TimeFormat.stored().time($0) }))
        case .chatMessage(let push):
            deliver(chat: ChatMessageNotification(push, preview: preview))
        case .mail(let push):
            deliver(MailNotification(push, preview: preview))
        case nil:
            deliver(.generic)
        }
    }

    /// iOS gives about 30 seconds; decrypting takes milliseconds, so this is only a safety net.
    override func serviceExtensionTimeWillExpire() {
        deliver(.generic)
    }

    /// The kind's own sound (a WAV in the app's bundle), the default one when the kind is unknown.
    private static func sound(for kind: NotificationKind?) -> UNNotificationSound {
        guard let kind else { return .default }
        return UNNotificationSound(named: UNNotificationSoundName(rawValue: kind.soundFile))
    }

    private func deliver(reminder shown: CalendarReminderNotification) {
        guard let contentHandler, let content else { return }
        self.contentHandler = nil
        content.title = shown.title
        content.subtitle = shown.subtitle
        content.body = shown.body
        content.threadIdentifier = shown.threadIdentifier
        content.categoryIdentifier = shown.categoryIdentifier
        content.targetContentIdentifier = shown.eventId
        content.sound = Self.sound(for: .calendar)
        // The phone schedules the reminders it knows too (ReminderCenter): that twin, pending or already shown, goes.
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [shown.localIdentifier])
        center.removeDeliveredNotifications(withIdentifiers: [shown.localIdentifier])
        var userInfo = content.userInfo
        userInfo.removeValue(forKey: PushReceiver.ciphertextKey)
        for (key, value) in shown.userInfo { userInfo[key] = value }
        content.userInfo = userInfo
        contentHandler(content)
    }

    private func deliver(chat shown: ChatMessageNotification) {
        guard let contentHandler, let content else { return }
        self.contentHandler = nil
        content.title = shown.title
        content.subtitle = shown.subtitle
        content.body = shown.body
        // One thread per conversation; the push's `key` makes the server replace the notification of a conversation.
        content.threadIdentifier = shown.threadIdentifier
        content.categoryIdentifier = shown.categoryIdentifier
        content.targetContentIdentifier = shown.conversationId
        content.sound = Self.sound(for: .chat)
        if let badge = shown.badge {
            content.badge = NSNumber(value: badge)
            BadgeMemory(NotificationPreview.mainDefaults).write(badge)
        }
        var userInfo = content.userInfo
        userInfo.removeValue(forKey: PushReceiver.ciphertextKey)
        for (key, value) in shown.userInfo { userInfo[key] = value }
        content.userInfo = userInfo
        contentHandler(content)
    }

    private func deliver(_ shown: MailNotification) {
        guard let contentHandler, let content else { return }
        self.contentHandler = nil
        content.title = shown.title
        content.subtitle = shown.subtitle
        content.body = shown.body
        content.threadIdentifier = shown.threadIdentifier
        content.categoryIdentifier = MailNotification.category
        // The generic fallback cannot know its kind: the default sound.
        content.sound = Self.sound(for: shown.kind)
        if let badge = shown.badge {
            content.badge = NSNumber(value: badge)
            BadgeMemory(NotificationPreview.mainDefaults).write(badge)
        }
        // The ciphertext is of no use past here.
        var userInfo = content.userInfo
        userInfo.removeValue(forKey: PushReceiver.ciphertextKey)
        if let link = shown.link {
            for (key, value) in link.userInfo { userInfo[key] = value }
            content.targetContentIdentifier = link.messageId
            // Where it arrived: a later move out of that folder takes the notification off the screen.
            if let folder = shown.folder { userInfo[MailLink.folderKey] = folder }
        }
        content.userInfo = userInfo
        contentHandler(content)
    }
}
