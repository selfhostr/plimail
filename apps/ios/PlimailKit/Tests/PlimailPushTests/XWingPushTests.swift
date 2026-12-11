#if canImport(CryptoKit)
import CryptoKit
import Foundation
import Testing

@testable import PlimailPush

/// The X-Wing layer against the bytes packages/push produced (XWingVectors.swift): CryptoKit's X-Wing, so iOS 26 or
/// macOS 26 and later; on an older system each test returns at once.
@Suite struct XWingDecryption {
    private static func webPushKeys(xwingSeed: Data?) throws -> PushKeys {
        var keys = try PushKeys(privateKey: XWingVectors.webPushPrivateKey, authSecret: XWingVectors.webPushAuthSecret)
        keys.xwingSeed = xwingSeed
        return keys
    }

    @Test func theSeedGivesTheInstancesPublicKey() throws {
        guard #available(iOS 26, macOS 26, *) else { return }
        #expect(try XWingPush.publicKey(seed: XWingVectors.seed) == XWingVectors.publicKey)
    }

    @Test func theInstancesFrameOpensToItsJSON() throws {
        guard #available(iOS 26, macOS 26, *) else { return }
        guard case .xwing(let encapsulated, let sealed) = try #require(PushFrame.parse(XWingVectors.frame)) else {
            Issue.record("not an X-Wing frame")
            return
        }
        let json = try XWingPush.open(encapsulated: encapsulated, sealed: sealed, seed: XWingVectors.seed)
        #expect(String(decoding: json, as: UTF8.self) == XWingVectors.plaintext)
        var tampered = sealed
        tampered[tampered.startIndex] ^= 1
        #expect(throws: (any Error).self) {
            try XWingPush.open(encapsulated: encapsulated, sealed: tampered, seed: XWingVectors.seed)
        }
        let other = try XWingPush.generate()
        #expect(other.seed.count == XWingPush.seedSize && other.publicKey.count == XWingPush.publicKeySize)
        #expect(throws: (any Error).self) { try XWingPush.open(encapsulated: encapsulated, sealed: sealed, seed: other.seed) }
    }

    @Test func bothPushesOfTheInstanceShowTheirMessage() throws {
        guard #available(iOS 26, macOS 26, *) else { return }
        let keys = try Self.webPushKeys(xwingSeed: XWingVectors.seed)
        let sealed = try #require(PushReceiver.push(userInfo: ["p": XWingVectors.xwingPush], keys: keys))
        #expect(sealed.subject == "Réunion 🗓️ jeudi")
        #expect(sealed.from == "Zoë Müller")
        let plain = try #require(PushReceiver.push(userInfo: ["p": XWingVectors.rfc8291OnlyPush], keys: keys))
        #expect(plain.messageId == "0190f3c2-9a1b-7c3d-8e4f-5a6b7c8d9e0f")
        #expect(plain.subject == nil)
    }

    @Test func anXWingPushWithoutTheSeedOrWithAnotherOneShowsTheGenericNotification() throws {
        guard #available(iOS 26, macOS 26, *) else { return }
        let userInfo: [AnyHashable: Any] = ["p": XWingVectors.xwingPush]
        #expect(PushReceiver.notification(userInfo: userInfo, keys: try Self.webPushKeys(xwingSeed: nil)) == .generic)
        let other = try XWingPush.generate().seed
        #expect(PushReceiver.notification(userInfo: userInfo, keys: try Self.webPushKeys(xwingSeed: other)) == .generic)
        // The RFC 8291 only push still shows its message whatever the X-Wing seed.
        let plain: [AnyHashable: Any] = ["p": XWingVectors.rfc8291OnlyPush]
        #expect(PushReceiver.notification(userInfo: plain, keys: try Self.webPushKeys(xwingSeed: nil)) != .generic)
    }
}
#endif
