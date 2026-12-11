#if canImport(CryptoKit)
import CryptoKit
import Foundation

/// The keys a Web Push sender encrypts for (RFC 8291): a P-256 key pair and a 16-byte auth secret, made on the
/// phone. The instance gets the public half with `push.registerDevice`; only this install can decrypt.
public struct PushKeys: Sendable, Equatable {
    /// The private scalar (32 bytes): the CryptoKit key is made from it when needed.
    let privateScalar: Data
    public let authSecret: Data
    /// The uncompressed public point (65 bytes, 0x04 X Y).
    public let publicKey: Data
    /// This install's X-Wing seed (32 bytes, iOS 26 and later), for the post-quantum layer (XWingPush): kept in its
    /// own Keychain item, nil before it was made or on an older iOS.
    public var xwingSeed: Data?

    /// A fresh pair and secret.
    public static func generate() -> PushKeys {
        var generator = SystemRandomNumberGenerator()
        let secret = Data((0..<16).map { _ in UInt8.random(in: .min ... .max, using: &generator) })
        let key = P256.KeyAgreement.PrivateKey()
        return PushKeys(privateScalar: key.rawRepresentation, authSecret: secret, publicKey: key.publicKey.x963Representation)
    }

    private init(privateScalar: Data, authSecret: Data, publicKey: Data) {
        self.privateScalar = privateScalar
        self.authSecret = authSecret
        self.publicKey = publicKey
    }

    /// From the 32-byte private scalar and the 16-byte auth secret (as stored, and as RFC 8291 gives its vectors).
    public init(privateKey raw: Data, authSecret: Data) throws {
        guard raw.count == 32, authSecret.count == 16,
            let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw)
        else { throw WebPushError.badKeys }
        self.init(privateScalar: Data(raw), authSecret: Data(authSecret), publicKey: key.publicKey.x963Representation)
    }

    /// What the Keychain holds: the private scalar, then the auth secret (48 bytes).
    public var stored: Data { privateScalar + authSecret }

    public init(stored: Data) throws {
        guard stored.count == 48 else { throw WebPushError.badKeys }
        try self.init(privateKey: Data(stored.prefix(32)), authSecret: Data(stored.suffix(16)))
    }

    /// `keys.p256dh` and `keys.auth` of `push.registerDevice`.
    public var p256dh: String { Base64URL.encode(publicKey) }
    public var auth: String { Base64URL.encode(authSecret) }
}

/// A push that does not decrypt: other keys, damaged, or not `aes128gcm`.
public enum WebPushError: Error, Equatable, Sendable {
    case badKeys
    case tooShort
    case badRecordSize
    case badKeyId
    case badSenderKey
    case doesNotDecrypt
    case truncatedRecord
    case noDelimiter
    case badDelimiter
}

/// Decrypts an `aes128gcm` Web Push message (RFC 8188 content coding, keyed as RFC 8291 §3.4 says): the header
/// (salt, record size, the sender's ephemeral public key), ECDH with this install's key, HKDF with the auth
/// secret, then AES-128-GCM record by record with the padding removed. The same steps as the Android app's
/// `WebPush.kt`.
public enum WebPush {
    private static let tagSize = 16
    private static let headerSize = 21

    public static func decrypt(_ body: Data, keys: PushKeys) throws -> Data {
        let bytes = [UInt8](body)
        guard bytes.count >= headerSize else { throw WebPushError.tooShort }
        let salt = Data(bytes[0..<16])
        let rs = Int(bytes[16]) << 24 | Int(bytes[17]) << 16 | Int(bytes[18]) << 8 | Int(bytes[19])
        let idLength = Int(bytes[20])
        guard rs >= tagSize + 2 else { throw WebPushError.badRecordSize }
        guard idLength == 65, bytes.count >= headerSize + idLength + tagSize + 1 else { throw WebPushError.badKeyId }
        let senderKey = Data(bytes[headerSize..<headerSize + idLength])
        let ciphertext = Array(bytes[(headerSize + idLength)...])

        // CryptoKit refuses a point off the curve: ECDH with our static key on one would leak it.
        let sender: P256.KeyAgreement.PublicKey
        do {
            sender = try P256.KeyAgreement.PublicKey(x963Representation: senderKey)
        } catch {
            throw WebPushError.badSenderKey
        }
        let shared: Data
        do {
            let own = try P256.KeyAgreement.PrivateKey(rawRepresentation: keys.privateScalar)
            shared = try own.sharedSecretFromKeyAgreement(with: sender).withUnsafeBytes { Data($0) }
        } catch {
            throw WebPushError.doesNotDecrypt
        }
        // RFC 8291 §3.4: the auth secret and both public keys go into the input keying material.
        let ikm = hmac(hmac(keys.authSecret, shared), info(keys.publicKey, senderKey))
        // RFC 8188 §2.2 and §2.3, with that IKM.
        let prk = hmac(salt, ikm)
        let cek = hmac(prk, label("Content-Encoding: aes128gcm")).prefix(16)
        let nonce = hmac(prk, label("Content-Encoding: nonce")).prefix(12)
        return try records(ciphertext, rs: rs, key: SymmetricKey(data: cek), nonce: [UInt8](nonce))
    }

    /// `"WebPush: info" || 0x00 || ua_public || as_public || 0x01`: HKDF-Expand to 32 bytes is one HMAC.
    static func info(_ receiver: Data, _ sender: Data) -> Data {
        var info = Data("WebPush: info".utf8)
        info.append(0)
        info.append(receiver)
        info.append(sender)
        info.append(1)
        return info
    }

    /// `label || 0x00 || 0x01`, for an HKDF-Expand of at most 32 bytes.
    static func label(_ text: String) -> Data {
        var label = Data(text.utf8)
        label.append(contentsOf: [0, 1])
        return label
    }

    private static func records(_ ciphertext: [UInt8], rs: Int, key: SymmetricKey, nonce: [UInt8]) throws -> Data {
        var out = Data()
        var offset = 0
        var seq: UInt64 = 0
        while offset < ciphertext.count {
            let end = min(offset + rs, ciphertext.count)
            let last = end == ciphertext.count
            guard end - offset >= tagSize + 1 else { throw WebPushError.truncatedRecord }
            let plain: [UInt8]
            do {
                let box = try AES.GCM.SealedBox(
                    nonce: AES.GCM.Nonce(data: recordNonce(nonce, seq)),
                    ciphertext: Data(ciphertext[offset..<end - tagSize]), tag: Data(ciphertext[end - tagSize..<end]))
                plain = [UInt8](try AES.GCM.open(box, using: key))
            } catch {
                throw WebPushError.doesNotDecrypt
            }
            // The data, a delimiter (2 on the last record, 1 before), then zeros.
            guard let delimiterAt = plain.lastIndex(where: { $0 != 0 }) else { throw WebPushError.noDelimiter }
            guard plain[delimiterAt] == (last ? 2 : 1) else { throw WebPushError.badDelimiter }
            out.append(contentsOf: plain[..<delimiterAt])
            offset = end
            seq += 1
        }
        return out
    }

    /// The nonce of record `seq`: its sequence number XORed into the last bytes (RFC 8188 §2.3).
    static func recordNonce(_ nonce: [UInt8], _ seq: UInt64) -> [UInt8] {
        var n = nonce
        for k in 0..<8 { n[11 - k] ^= UInt8(truncatingIfNeeded: seq >> (8 * UInt64(k))) }
        return n
    }

    static func hmac(_ key: Data, _ data: Data) -> Data {
        Data(HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: key)))
    }
}
#endif
