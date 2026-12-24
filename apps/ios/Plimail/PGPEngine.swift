import Foundation
import Pgpcore
import PlimailKit

// The app's side of PGPCore (apps/ios/PGPCore, GopenPGP bound by gomobile): what the web app does with OpenPGP.js
// in apps/web/src/pgp. Private keys arrive from the server encrypted with their passphrase and are opened here; an
// opened key stays in PGPCore's memory, in this process only, never on disk, in the Keychain or in a log, and is
// wiped when the app locks or signs out. A decrypted message lives in the reader's state and nowhere else.

enum PGPEngineError: Error, Equatable {
    /// PGPCore's code: `invalidKey`, `unprotectedKey`, `wrongPassphrase`, `invalidMessage`, `decryptFailed`...
    case code(String)
}

/// Where a message's OpenPGP content is (PGPCore's `Analysis`).
struct PGPAnalysis: Decodable, Sendable {
    /// `encrypted`, `signed`, `inlineEncrypted`, `inlineSigned`, `partlySigned`, or empty.
    var kind: String
    var armored: String?
    var signedData: Data?
    var signature: String?
    var cleartext: String?

    var isEncrypted: Bool { kind == "encrypted" || kind == "inlineEncrypted" }
}

/// What a signature says (PGPCore's `Verification`).
struct PGPVerification: Decodable, Sendable, Hashable {
    /// `none`, `good`, `bad`, `unknownKey`.
    var state: String
    var keyId: String?
    var fingerprint: String?
    /// What the signature covers, when the message shows more than that: shown in its place.
    var text: String?
}

/// A decrypted message (PGPCore's `Opened`): text only, never HTML.
struct PGPOpened: Decodable, Sendable {
    struct File: Decodable, Sendable, Identifiable, Hashable {
        var filename: String
        var mimeType: String
        var data: Data?

        var id: String { filename + "|" + mimeType + "|\(data?.count ?? 0)" }
    }

    var text: String
    var subject: String?
    var attachments: [File]
    var signature: PGPVerification
    /// It holds a signature that covers a part of it only.
    var partlySigned: Bool?
}

/// What a key says about itself (PGPCore's `KeyInfo`).
struct PGPKeyInfo: Decodable, Sendable, Hashable {
    var fingerprint: String
    var userIds: [String]
    var emails: [String]
    var created: Int64
    var canEncrypt: Bool
    var expired: Bool
    var revoked: Bool
    var isPrivate: Bool
}

/// One of the user's private keys, opened. Only the reference crosses into Swift; the key material stays in
/// PGPCore, which wipes it when this goes away.
final class PGPUnlockedKey: @unchecked Sendable {
    let fingerprint: String
    fileprivate let handle: PgpcoreUnlockedKey

    fileprivate init(_ handle: PgpcoreUnlockedKey) {
        self.handle = handle
        fingerprint = handle.fingerprint().lowercased()
    }

    deinit { handle.clear() }
}

/// PGPCore's functions, every one off the main thread: decryption and the account password's derivation take a
/// moment, and so does parsing a large message or a key.
enum PGPEngine {
    private static func decode<T: Decodable>(_ type: T.Type, _ data: Data?) throws -> T {
        guard let data else { throw PGPEngineError.code("invalidMessage") }
        return try JSONDecoder().decode(type, from: data)
    }

    private static func code(_ error: NSError?) -> PGPEngineError {
        .code(error?.localizedDescription ?? "failed")
    }

    private static func json(_ strings: [String]) -> Data {
        (try? JSONEncoder().encode(strings)) ?? Data("[]".utf8)
    }

    static func analyze(_ raw: Data) async throws -> PGPAnalysis {
        try await Task.detached(priority: .userInitiated) {
            var error: NSError?
            let data = PgpcoreAnalyze(raw, &error)
            if let error { throw Self.code(error) }
            return try Self.decode(PGPAnalysis.self, data)
        }.value
    }

    private static func deliveryAddresses(_ raw: Data) -> [String] {
        (try? Self.decode([String].self, PgpcoreDeliveryAddresses(raw))) ?? []
    }

    static func verifyDetached(_ data: Data, signature: String, keys: [String]) async -> PGPVerification {
        await Task.detached(priority: .userInitiated) {
            (try? Self.decode(PGPVerification.self, PgpcoreVerifyDetached(data, signature, Self.json(keys))))
                ?? PGPVerification(state: "bad")
        }.value
    }

    static func verifyCleartext(_ cleartext: String, keys: [String]) async -> PGPVerification {
        await Task.detached(priority: .userInitiated) {
            (try? Self.decode(PGPVerification.self, PgpcoreVerifyCleartext(cleartext, Self.json(keys))))
                ?? PGPVerification(state: "bad")
        }.value
    }

    /// The key IDs the message is encrypted to; `0000000000000000` is a hidden recipient.
    private static func encryptionKeyIds(_ armored: String) throws -> [String] {
        var error: NSError?
        let data = PgpcoreEncryptionKeyIDs(armored, &error)
        if let error { throw Self.code(error) }
        return try Self.decode([String].self, data)
    }

    private static let wildcardKeyId = PgpcoreWildcardKeyID

    private static func keyMatches(_ armoredKey: String, keyIds: [String]) -> Bool {
        PgpcoreKeyMatches(armoredKey, Self.json(keyIds))
    }

    /// Who an encrypted message is for, as far as the user's keys go.
    struct Recipients: Sendable {
        /// The message names no recipient (a hidden one): every key is worth a try.
        var hidden: Bool
        /// The ids of the user's keys it is encrypted to.
        var named: Set<String>
        /// The addresses it was delivered to, from its own headers.
        var deliveredTo: [String]
    }

    /// Reads the message's recipients and each of the user's keys in PGPCore. Off the main thread like every other
    /// call into it: parsing a large message or a handful of keys there holds up the screen that has just opened.
    static func recipients(of armored: String, raw: Data, keys: [PGPOwnKey]) async throws -> Recipients {
        try await Task.detached(priority: .userInitiated) {
            let ids = try Self.encryptionKeyIds(armored)
            let named = Set(keys.filter { Self.keyMatches($0.armoredPublic, keyIds: ids) }.map(\.id))
            return Recipients(
                hidden: ids.contains(Self.wildcardKeyId), named: named, deliveredTo: Self.deliveryAddresses(raw))
        }.value
    }

    static func inspect(_ armored: String) async throws -> [PGPKeyInfo] {
        try await Task.detached(priority: .userInitiated) {
            var error: NSError?
            let data = PgpcoreInspectKeys(armored, &error)
            if let error { throw Self.code(error) }
            return try Self.decode([PGPKeyInfo].self, data)
        }.value
    }

    /// Opens a private key: with its own passphrase, or for a `login` key with the account password and the user's
    /// salt (`pgp.kdf`).
    static func unlock(_ key: PGPOwnKey, secret: String, salt: String?) async throws -> PGPUnlockedKey {
        let armored = key.armoredPrivate
        let protection = key.protection
        return try await Task.detached(priority: .userInitiated) {
            var passphrase = secret
            if protection == .login {
                var error: NSError?
                passphrase = PgpcoreLoginPassphrase(secret, salt ?? "", &error)
                if let error { throw Self.code(error) }
            }
            var error: NSError?
            let handle = PgpcoreUnlock(armored, Data(passphrase.utf8), &error)
            if let error { throw Self.code(error) }
            guard let handle else { throw PGPEngineError.code("invalidKey") }
            return PGPUnlockedKey(handle)
        }.value
    }

    static func decrypt(_ armored: String, with key: PGPUnlockedKey, senderKeys: [String]) async throws -> PGPOpened {
        try await Task.detached(priority: .userInitiated) {
            var error: NSError?
            let data = PgpcoreDecrypt(armored, key.handle, Self.json(senderKeys), &error)
            if let error { throw Self.code(error) }
            return try Self.decode(PGPOpened.self, data)
        }.value
    }
}

/// The keys the user opened and asked the app to keep, by fingerprint: in this process's memory only, forgotten
/// when the app locks or signs out (as the web keeps them for the tab).
@MainActor
final class PGPSession {
    static let shared = PGPSession()
    private var keys: [String: PGPUnlockedKey] = [:]

    func key(_ fingerprint: String) -> PGPUnlockedKey? { keys[fingerprint.lowercased()] }

    func remember(_ key: PGPUnlockedKey) { keys[key.fingerprint] = key }

    func forgetAll() { keys.removeAll() }
}
