#if canImport(CryptoKit)
import CryptoKit
import Foundation
import Testing

@testable import PlimailPush

/// RFC 8291 appendix A, then the cases the appendix does not cover with messages encrypted here as the instance does.
@Suite struct WebPushDecryption {
    static let uaPrivate = Base64URL.decode("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94")!
    static let uaPublic = Base64URL.decode(
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4")!
    static let authSecret = Base64URL.decode("BTBZMqHH6r4Tts7J_aSIgg")!
    static let message = Base64URL.decode(
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
    )!

    static func rfcKeys() throws -> PushKeys { try PushKeys(privateKey: uaPrivate, authSecret: authSecret) }

    @Test func theMessageOfAppendixADecryptsToItsPlaintext() throws {
        let keys = try Self.rfcKeys()
        #expect(keys.publicKey == Self.uaPublic)
        let plain = try WebPush.decrypt(Self.message, keys: keys)
        #expect(String(decoding: plain, as: UTF8.self) == "When I grow up, I want to be a watermelon")
    }

    @Test func aChangedByteAnotherAuthSecretOrAnotherKeyDoesNotDecrypt() throws {
        let keys = try Self.rfcKeys()
        var tampered = Self.message
        tampered[tampered.count - 20] ^= 1
        #expect(throws: WebPushError.doesNotDecrypt) { try WebPush.decrypt(tampered, keys: keys) }
        let otherAuth = try PushKeys(privateKey: Self.uaPrivate, authSecret: Data(count: 16))
        #expect(throws: WebPushError.doesNotDecrypt) { try WebPush.decrypt(Self.message, keys: otherAuth) }
        #expect(throws: WebPushError.doesNotDecrypt) { try WebPush.decrypt(Self.message, keys: .generate()) }
        #expect(throws: WebPushError.badKeyId) { try WebPush.decrypt(Self.message.prefix(40), keys: keys) }
        #expect(throws: WebPushError.tooShort) { try WebPush.decrypt(Data(count: 20), keys: keys) }
    }

    @Test func aSenderKeyOffTheCurveIsRefusedBeforeAnyECDH() throws {
        var bad = Self.message
        bad[21 + 64] ^= 1
        #expect(throws: WebPushError.badSenderKey) { try WebPush.decrypt(bad, keys: try Self.rfcKeys()) }
    }

    @Test func keysRoundTripThroughStorageAndDecryptAPaddedMessageOfSeveralRecords() throws {
        let keys = try PushKeys(stored: PushKeys.generate().stored)
        #expect(keys.p256dh.count == 87)
        #expect(keys.auth.count == 22)
        #expect(keys.publicKey.first == 0x04)
        let plain = Data(#"{"v":1,"type":"new_mail","subject":"Café à 10 h"}"#.utf8)
        #expect(try WebPush.decrypt(Sender.encrypt(plain, for: keys, rs: 4096, padding: 30), keys: keys) == plain)
        #expect(try WebPush.decrypt(Sender.encrypt(plain, for: keys, rs: 40, padding: 5), keys: keys) == plain)
    }

    @Test func theLastRecordMustEndWithTheLastDelimiter() throws {
        let keys = PushKeys.generate()
        let body = try Sender.encrypt(Data("x".utf8), for: keys, rs: 4096, lastDelimiter: 1)
        #expect(throws: WebPushError.badDelimiter) { try WebPush.decrypt(body, keys: keys) }
    }

    @Test func storedKeysOfTheWrongSizeAreRefused() {
        #expect(throws: WebPushError.badKeys) { try PushKeys(stored: Data(count: 47)) }
        #expect(throws: WebPushError.badKeys) { try PushKeys(privateKey: Self.uaPrivate, authSecret: Data(count: 15)) }
    }
}

@Suite struct ReceivingAPush {
    private static let account = "a0000000-0000-4000-8000-000000000001"
    private static let message = "b0000000-0000-4000-8000-000000000002"

    private func userInfo(_ json: String, for keys: PushKeys) throws -> [AnyHashable: Any] {
        let body = try Sender.encrypt(Data(json.utf8), for: keys, rs: 4096, padding: 12)
        return ["p": Base64URL.encode(body)]
    }

    @Test func aPushWithPreviewsShowsTheSenderAndTheSubjectGroupedByAccount() throws {
        let keys = PushKeys.generate()
        let json = """
            {"v":1,"type":"new_mail","accountId":"\(Self.account)","folder":"INBOX","count":3,
             "messageId":"\(Self.message)","unreadCount":14,"from":"Alice Martin","subject":"Réunion de jeudi"}
            """
        let shown = PushReceiver.notification(userInfo: try userInfo(json, for: keys), keys: keys)
        #expect(shown.title == "Alice Martin")
        #expect(shown.subtitle == "Mail · 3 nouveaux messages")
        #expect(shown.body == "Réunion de jeudi")
        #expect(shown.threadIdentifier == "account:\(Self.account)")
        #expect(shown.badge == 14)
        #expect(shown.link == MailLink(accountId: Self.account, messageId: Self.message))
        #expect(MailLink(userInfo: try #require(shown.link).userInfo) == shown.link)
    }

    @Test func aPushWithoutPreviewsSaysNewMailAndStillOpensTheMessage() throws {
        let keys = PushKeys.generate()
        let json = #"{"v":1,"type":"new_mail","accountId":"\#(Self.account)","folder":"INBOX","count":1,"messageId":"\#(Self.message)"}"#
        let shown = PushReceiver.notification(userInfo: try userInfo(json, for: keys), keys: keys)
        #expect(shown.title == "Nouveau message")
        #expect(shown.subtitle == "Mail")
        #expect(shown.body.isEmpty)
        #expect(shown.badge == nil)
        #expect(shown.link?.messageId == Self.message)
    }

    @Test func anythingThatDoesNotDecryptOrParseFallsBackToTheGenericNotification() throws {
        let keys = PushKeys.generate()
        let valid = #"{"v":1,"type":"new_mail","accountId":"\#(Self.account)","folder":"INBOX","count":1,"messageId":"\#(Self.message)"}"#
        // No keys yet (signed out), other keys, no ciphertext, not base64url, not JSON, a later version.
        #expect(PushReceiver.notification(userInfo: try userInfo(valid, for: keys), keys: nil) == .generic)
        #expect(PushReceiver.notification(userInfo: try userInfo(valid, for: keys), keys: .generate()) == .generic)
        #expect(PushReceiver.notification(userInfo: ["aps": "alert"], keys: keys) == .generic)
        #expect(PushReceiver.notification(userInfo: ["p": "%%%"], keys: keys) == .generic)
        #expect(PushReceiver.notification(userInfo: try userInfo("watermelon", for: keys), keys: keys) == .generic)
        let later = valid.replacingOccurrences(of: #""v":1"#, with: #""v":2"#)
        #expect(PushReceiver.notification(userInfo: try userInfo(later, for: keys), keys: keys) == .generic)
    }
}

/// The instance's side (RFC 8291 §3 and RFC 8188 §2), as `packages/push` does it.
enum Sender {
    static func encrypt(_ plain: Data, for keys: PushKeys, rs: Int, padding: Int = 0, lastDelimiter: UInt8 = 2) throws
        -> Data
    {
        let sender = P256.KeyAgreement.PrivateKey()
        let senderPublic = sender.publicKey.x963Representation
        let receiver = try P256.KeyAgreement.PublicKey(x963Representation: keys.publicKey)
        let shared = try sender.sharedSecretFromKeyAgreement(with: receiver).withUnsafeBytes { Data($0) }
        let salt = Data((0..<16).map { UInt8($0) })
        let ikm = WebPush.hmac(WebPush.hmac(keys.authSecret, shared), WebPush.info(keys.publicKey, senderPublic))
        let prk = WebPush.hmac(salt, ikm)
        let cek = SymmetricKey(data: WebPush.hmac(prk, WebPush.label("Content-Encoding: aes128gcm")).prefix(16))
        let nonce = [UInt8](WebPush.hmac(prk, WebPush.label("Content-Encoding: nonce")).prefix(12))
        // Records of rs bytes of ciphertext: rs - 16 of plaintext, of which one is the delimiter.
        let chunk = rs - 17
        let bytes = [UInt8](plain)
        var pieces = stride(from: 0, to: bytes.count, by: chunk).map { Array(bytes[$0..<min($0 + chunk, bytes.count)]) }
        if pieces.isEmpty { pieces = [[]] }
        var out = salt
        out.append(contentsOf: withUnsafeBytes(of: UInt32(rs).bigEndian) { Array($0) })
        out.append(UInt8(senderPublic.count))
        out.append(senderPublic)
        for (seq, piece) in pieces.enumerated() {
            let last = seq == pieces.count - 1
            var record = piece
            record.append(last ? lastDelimiter : 1)
            if last { record.append(contentsOf: [UInt8](repeating: 0, count: min(padding, chunk - piece.count))) }
            let box = try AES.GCM.seal(
                record, using: cek, nonce: AES.GCM.Nonce(data: WebPush.recordNonce(nonce, UInt64(seq))))
            out.append(box.ciphertext)
            out.append(box.tag)
        }
        return out
    }
}
#endif
