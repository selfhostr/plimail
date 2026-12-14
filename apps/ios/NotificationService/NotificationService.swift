import Foundation
import PlimailPush
import PlimailWidgetData
import UserNotifications
import WidgetKit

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
        let push = PushReceiver.push(userInfo: request.content.userInfo, keys: PushKeyStore.main.load())
        // First: once the notification is handed over, iOS may end the extension.
        if let push { Self.updateWidgets(with: push) }
        let preview = NotificationPreview.load(from: NotificationPreview.mainDefaults)
        deliver(push.map { MailNotification($0, preview: preview) } ?? .generic)
    }

    /// The widgets count the new mail at once, without waiting for the app to be opened (WidgetSnapshot).
    private static func updateWidgets(with push: NewMailPush) {
        let store = WidgetSnapshotStore.main
        guard var snapshot = store.load() else { return }
        let before = snapshot
        snapshot.recordNewMail(
            accountId: push.accountId, folder: push.folder, count: push.count, unreadTotal: push.unreadCount,
            messageId: push.messageId, sender: push.from, subject: push.subject, at: Date())
        guard snapshot != before, (try? store.save(snapshot)) != nil else { return }
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// iOS gives about 30 seconds; decrypting takes milliseconds, so this is only a safety net.
    override func serviceExtensionTimeWillExpire() {
        deliver(.generic)
    }

    private func deliver(_ shown: MailNotification) {
        guard let contentHandler, let content else { return }
        self.contentHandler = nil
        content.title = shown.title
        content.subtitle = shown.subtitle
        content.body = shown.body
        content.threadIdentifier = shown.threadIdentifier
        content.categoryIdentifier = MailNotification.category
        if let badge = shown.badge { content.badge = NSNumber(value: badge) }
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
