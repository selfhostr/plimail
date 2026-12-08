import PlimailPush
import UserNotifications

/// Runs for each push of the relay (`mutable-content`): decrypts the instance's ciphertext with this install's keys
/// (in the App Group's Keychain) and shows the sender and the subject, grouped by mail account, with "Marquer comme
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
        let shown = PushReceiver.notification(userInfo: request.content.userInfo, keys: PushKeyStore.main.load())
        deliver(shown)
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
        }
        content.userInfo = userInfo
        contentHandler(content)
    }
}
