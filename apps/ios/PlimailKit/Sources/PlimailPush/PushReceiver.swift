#if canImport(CryptoKit)
import Foundation

/// What the Notification Service Extension shows for an APNs push from the relay: its `p` is the instance's
/// `aes128gcm` ciphertext, base64url (`CIPHERTEXT_KEY` of apps/push-relay/src/providers/types.ts). Anything that
/// goes wrong gives the generic notification, never an error: a mail notification must still show.
public enum PushReceiver {
    public static let ciphertextKey = "p"

    public static func notification(userInfo: [AnyHashable: Any], keys: PushKeys?) -> MailNotification {
        guard let keys, let text = userInfo[ciphertextKey] as? String, let body = Base64URL.decode(text),
            let plain = try? WebPush.decrypt(body, keys: keys), let push = NewMailPush.parse(plain)
        else { return .generic }
        return MailNotification(push)
    }
}
#endif
