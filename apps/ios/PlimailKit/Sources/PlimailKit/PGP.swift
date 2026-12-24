public import Foundation
import HTTPTypes
internal import OpenAPIRuntime

// The OpenPGP keys the server stores (specs/api/pgp.md) and the rules of reading a signed or encrypted message,
// as the web app has them (apps/web/src/pgp/reader.ts). The cryptography itself is the app's (PGPCore): the server
// never sees a passphrase, an unlocked key or a decrypted message, and nothing here does either.

/// What the server says a message is (`pgp` of its body).
public enum PGPKind: String, Sendable, Hashable, Codable {
    case encrypted, signed
}

/// One of the user's own keys (`PgpOwnKey`). `armoredPrivate` is the private key encrypted with its passphrase,
/// as the server stores it; it opens only on the phone, with that passphrase.
public struct PGPOwnKey: Sendable, Hashable, Identifiable {
    public enum Protection: String, Sendable, Hashable {
        /// Its own passphrase.
        case passphrase
        /// A passphrase derived from the account password (PGPCore's `LoginPassphrase`).
        case login
    }

    public var id: String
    public var fingerprint: String
    public var emails: [String]
    public var userIds: [String]
    public var armoredPublic: String
    public var armoredPrivate: String
    public var protection: Protection
    public var auto: Bool
    public var stale: Bool
    public var created: Date?

    public init(
        id: String, fingerprint: String, emails: [String], userIds: [String] = [], armoredPublic: String,
        armoredPrivate: String, protection: Protection, auto: Bool = false, stale: Bool = false, created: Date? = nil
    ) {
        self.id = id
        self.fingerprint = fingerprint
        self.emails = emails
        self.userIds = userIds
        self.armoredPublic = armoredPublic
        self.armoredPrivate = armoredPrivate
        self.protection = protection
        self.auto = auto
        self.stale = stale
        self.created = created
    }
}

/// A correspondent's public key in the user's keyring (`PgpKeyringEntry`), one per address.
public struct PGPRingKey: Sendable, Hashable, Identifiable {
    public var id: String
    public var email: String
    public var fingerprint: String
    public var armored: String
    /// `manual`, `wkd`, `autocrypt` or `attachment`.
    public var source: String
    /// The user checked the fingerprint with its owner.
    public var verified: Bool

    public init(id: String, email: String, fingerprint: String, armored: String, source: String, verified: Bool) {
        self.id = id
        self.email = email
        self.fingerprint = fingerprint
        self.armored = armored
        self.source = source
        self.verified = verified
    }
}

/// A key the server knows for an address (`PgpLookupKey`).
public struct PGPSenderKey: Sendable, Hashable {
    public var fingerprint: String
    public var armored: String
    public var verified: Bool

    public init(fingerprint: String, armored: String, verified: Bool) {
        self.fingerprint = fingerprint
        self.armored = armored
        self.verified = verified
    }
}

/// What a signature says to the reader, with the trust the user gave the key.
public enum PGPVerdict: String, Sendable, Hashable {
    /// Good, by a key the user marked verified.
    case verified
    /// Good, by a key the user has but did not verify.
    case good
    /// It does not match the content: the message may have been altered.
    case bad
    /// Made by a key the user does not have.
    case unknown
    /// Only part of the message is signed (a list footer after it, a signed block quoted in a reply).
    case partial
    /// Not signed.
    case unsigned

    /// The verdict of PGPCore's signature `state` (`good`, `bad`, `unknownKey`, `none`) made by `fingerprint`;
    /// `partly`: the decrypted message holds a signature over a part of it only.
    public init(state: String, fingerprint: String?, senderKeys: [PGPSenderKey], partly: Bool = false) {
        switch state {
        case "bad": self = .bad
        case "unknownKey": self = .unknown
        case "good":
            let row = senderKeys.first { $0.fingerprint.lowercased() == fingerprint?.lowercased() }
            self = row?.verified == true ? .verified : .good
        default: self = partly ? .partial : .unsigned
        }
    }
}

/// The fingerprint in groups of four, as the web shows it: `ABCD 1234 …`.
public func formatFingerprint(_ fingerprint: String) -> String {
    let hex = fingerprint.uppercased().filter { !$0.isWhitespace }
    var out = ""
    for (i, c) in hex.enumerated() {
        if i > 0 && i % 4 == 0 { out.append(" ") }
        out.append(c)
    }
    return out
}

/// The user's keys to try on an encrypted message, best first: the ones it names; for a hidden recipient (it names
/// none) all of them, those of the addresses it was delivered to first.
public func decryptionCandidates(
    _ keys: [PGPOwnKey], named: (PGPOwnKey) -> Bool, hiddenRecipient: Bool, deliveredTo: [String]
) -> [PGPOwnKey] {
    let matching = keys.filter(named)
    if !matching.isEmpty || !hiddenRecipient { return matching }
    let prefer = Set(deliveredTo.map { $0.lowercased() })
    let first = keys.filter { $0.emails.contains { prefer.contains($0.lowercased()) } }
    return first + keys.filter { key in !first.contains { $0.id == key.id } }
}

extension PlimailClient {
    // MARK: OpenPGP

    /// The user's own keys, oldest first.
    public func pgpOwnKeys() async throws -> [PGPOwnKey] {
        try await signedIn {
            switch try await client.pgpListKeys() {
            case .ok(let ok):
                return try ok.body.json.keys.map { row in
                    PGPOwnKey(
                        id: row.id, fingerprint: row.fingerprint, emails: row.emails, userIds: row.userIds,
                        armoredPublic: row.armoredPublic, armoredPrivate: row.armoredPrivate,
                        protection: PGPOwnKey.Protection(rawValue: row.protection.rawValue) ?? .passphrase,
                        auto: row.auto, stale: row.stale,
                        created: try? FlexibleISO8601Transcoder().decode(row.keyCreatedAt ?? row.createdAt))
                }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The correspondents' public keys, one row per address and key.
    public func pgpKeyring() async throws -> [PGPRingKey] {
        try await signedIn {
            switch try await client.pgpListKeyring() {
            case .ok(let ok):
                return try ok.body.json.keys.map {
                    PGPRingKey(
                        id: $0.id, email: $0.email, fingerprint: $0.fingerprint, armored: $0.armored,
                        source: $0.source.rawValue, verified: $0.verified)
                }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Adds every public key of `armored` to the keyring, one row per address of its user IDs. The server refuses a
    /// private key (`badRequest`). Answers the rows added.
    @discardableResult
    public func addToPgpKeyring(armored: String) async throws -> [PGPRingKey] {
        try await signedIn {
            switch try await client.pgpAddToKeyring(body: .json(.init(armored: armored, source: .manual, explicit: true))) {
            case .created(let ok):
                return try ok.body.json.added.map {
                    PGPRingKey(
                        id: $0.id, email: $0.email, fingerprint: $0.fingerprint, armored: $0.armored,
                        source: $0.source.rawValue, verified: $0.verified)
                }
            case .badRequest(let r):
                let error = try? r.body.json
                throw PlimailError.rejected(error?.code ?? "badRequest", message: error?.error)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Marks a keyring key as checked with its owner, or not.
    public func setPgpKeyVerified(fingerprint: String, _ verified: Bool) async throws {
        try await signedIn {
            switch try await client.pgpSetVerified(path: .init(fingerprint: fingerprint), body: .json(.init(verified: verified))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func removeFromPgpKeyring(fingerprint: String) async throws {
        try await signedIn {
            switch try await client.pgpRemoveFromKeyring(path: .init(fingerprint: fingerprint)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The keys the user has for `email`: their own, then the keyring's. Never a directory: asking the sender's
    /// domain for their key when a message is opened would tell them it was read.
    public func pgpLocalKeys(for email: String) async throws -> [PGPSenderKey] {
        let address = email.lowercased()
        return try await signedIn {
            let body = Components.Schemas.PgpLookupRequest(emails: [address], local: try .init(unvalidatedValue: true))
            switch try await client.pgpLookup(body: .json(body)) {
            case .ok(let ok):
                let results = try ok.body.json.results.additionalProperties
                return (results[address] ?? results[email])?.keys.map {
                    PGPSenderKey(fingerprint: $0.fingerprint, armored: $0.armored, verified: $0.verified)
                } ?? []
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The message's source as the server holds it: what an OpenPGP message is read from. Fetched by hand: the
    /// server answers `message/rfc822`, which the generated client, expecting the contract's octet-stream, refuses.
    public func rawMessage(id: String, maxBytes: Int = 60 << 20) async throws -> Data {
        try await rawGet("/api/mail/messages/\(Self.queryEscape(id))/raw.eml", operation: "mail_getRawMessage", maxBytes: maxBytes)
    }

    private func rawGet(_ path: String, operation: String, maxBytes: Int) async throws -> Data {
        try await signedIn {
            let request = HTTPRequest(method: .get, scheme: nil, authority: nil, path: path)
            let (response, body) = try await AuthMiddleware(store: store).intercept(
                request, body: nil, baseURL: serverURL, operationID: operation
            ) { request, body, baseURL in
                try await transport.send(request, body: body, baseURL: baseURL, operationID: operation)
            }
            try ApiShapeMiddleware.verify(response, operationID: operation)
            switch response.status.code {
            case 200:
                guard let body else { throw PlimailError.rejected("emptyBody", message: nil) }
                return try await Data(collecting: body, upTo: maxBytes)
            case 401: throw PlimailError.unauthorized(nil)
            default: throw PlimailError.rejected("status\(response.status.code)", message: nil)
            }
        }
    }

    /// The user's key-derivation salt (`pgp.kdf`, base64), for a key the account password protects. Not in the
    /// contract's OpenAPI document (specs/api/v1-1-empty.md), so fetched by hand.
    public func pgpKdfSalt() async throws -> String {
        struct Salt: Decodable { var salt: String }
        let data = try await rawGet("/api/pgp/kdf", operation: "pgp_kdf", maxBytes: 4096)
        return try JSONDecoder().decode(Salt.self, from: data).salt
    }
}
