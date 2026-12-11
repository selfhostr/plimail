#if canImport(CryptoKit)
import CryptoKit
import Foundation

/// The post-quantum layer of a push (specs/api/push.md#post-quantum-layer): X-Wing (ML-KEM-768 + X25519) in
/// CryptoKit, iOS 26 and later only. The instance seals the JSON to this install's X-Wing public key, then encrypts
/// the frame with RFC 8291 as before: a push recorded today stays closed to a quantum computer later. The same steps
/// as packages/push/src/xwing.ts; XWingVectors.swift holds the bytes both sides are tested with.
@available(iOS 26, macOS 26, *)
public enum XWingPush {
    /// The X-Wing decapsulation key is a 32-byte seed: what the Keychain holds.
    public static let seedSize = 32
    public static let publicKeySize = 1216
    static let info = Data("Plimail push X-Wing v1".utf8)

    /// A fresh key: its seed (to keep) and its public key (for `push.registerDevice`).
    public static func generate() throws -> (seed: Data, publicKey: Data) {
        let key = try XWingMLKEM768X25519.PrivateKey()
        return (key.seedRepresentation, key.publicKey.rawRepresentation)
    }

    public static func publicKey(seed: Data) throws -> Data {
        try XWingMLKEM768X25519.PrivateKey(seedRepresentation: seed, publicKey: nil).publicKey.rawRepresentation
    }

    /// `PushFrame.xwing` to the JSON: decapsulation, HKDF-SHA256 to an AES-256 key and a nonce, AES-GCM with the
    /// version byte as additional data.
    public static func open(encapsulated: Data, sealed: Data, seed: Data) throws -> Data {
        let key = try XWingMLKEM768X25519.PrivateKey(seedRepresentation: seed, publicKey: nil)
        let shared = try key.decapsulate(encapsulated)
        let okm = HKDF<SHA256>.deriveKey(inputKeyMaterial: shared, salt: Data(), info: info, outputByteCount: 44)
            .withUnsafeBytes { Data($0) }
        let box = try AES.GCM.SealedBox(
            nonce: AES.GCM.Nonce(data: okm.suffix(12)), ciphertext: sealed.dropLast(PushFrame.tagSize),
            tag: sealed.suffix(PushFrame.tagSize))
        return try AES.GCM.open(box, using: SymmetricKey(data: okm.prefix(32)), authenticating: Data([PushFrame.xwingV1]))
    }
}
#endif
