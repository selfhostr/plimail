#if canImport(CryptoKit)
import Foundation
import os

/// What the Notification Service Extension shows for an APNs push from the relay: its `p` is the instance's
/// `aes128gcm` ciphertext, base64url (`CIPHERTEXT_KEY` of apps/push-relay/src/providers/types.ts). Inside it, the
/// JSON or, for an install with an X-Wing key, that JSON sealed to it (PushFrame). Anything that goes wrong gives the
/// generic notification, never an error, and is logged: a mail notification must still show.
public enum PushReceiver {
    public static let ciphertextKey = "p"
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "Plimail", category: "push")

    public static func notification(userInfo: [AnyHashable: Any], keys: PushKeys?) -> MailNotification {
        push(userInfo: userInfo, keys: keys).map { MailNotification($0) } ?? .generic
    }

    /// The decrypted push, nil when it cannot be read: the widgets' snapshot takes the new mail from it too.
    public static func push(userInfo: [AnyHashable: Any], keys: PushKeys?) -> NewMailPush? {
        plaintext(userInfo: userInfo, keys: keys).flatMap(NewMailPush.parse)
    }

    /// What the extension shows of a push: the reminder of an event when it is one, else the new mail, else nothing
    /// (the generic notification). The reminder is tried first: a push that is not a new mail is never "Nouveau message".
    public enum Decrypted: Equatable, Sendable {
        case mail(NewMailPush)
        case calendarReminder(CalendarReminderPush)
        case chatMessage(ChatMessagePush)
    }

    public static func decrypted(userInfo: [AnyHashable: Any], keys: PushKeys?) -> Decrypted? {
        guard let plain = plaintext(userInfo: userInfo, keys: keys) else { return nil }
        if let reminder = CalendarReminderPush.parse(plain) { return .calendarReminder(reminder) }
        if let chat = ChatMessagePush.parse(plain) { return .chatMessage(chat) }
        return NewMailPush.parse(plain).map(Decrypted.mail)
    }

    private static func plaintext(userInfo: [AnyHashable: Any], keys: PushKeys?) -> Data? {
        guard let keys, let text = userInfo[ciphertextKey] as? String, let body = Base64URL.decode(text) else {
            log.error("push: no keys or no ciphertext, generic notification")
            return nil
        }
        let plain: Data
        do {
            plain = try WebPush.decrypt(body, keys: keys)
        } catch {
            log.error("push: the RFC 8291 layer did not open (\(String(describing: error), privacy: .public))")
            return nil
        }
        do {
            return try PushFrame.payload(plain, openXWing: xwingOpener(keys))
        } catch {
            log.error("push: the payload did not open (\(String(describing: error), privacy: .public))")
            return nil
        }
    }

    /// Opens the X-Wing layer with this install's seed: iOS 26 and later, once the seed exists.
    static func xwingOpener(_ keys: PushKeys) -> PushFrame.XWingOpener? {
        guard #available(iOS 26, macOS 26, *), let seed = keys.xwingSeed else { return nil }
        return { encapsulated, sealed in try XWingPush.open(encapsulated: encapsulated, sealed: sealed, seed: seed) }
    }
}
#endif
