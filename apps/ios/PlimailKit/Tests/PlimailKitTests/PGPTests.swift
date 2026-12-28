import Foundation
import HTTPTypes
import PlimailKitTesting
import Testing

@testable import PlimailKit

private func signedIn() async throws -> (PlimailClient, FixtureTransport) {
    let transport = FixtureTransport()
    let client = PlimailClient(
        serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
    _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
    _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
    return (client, transport)
}

private let signedMessage = "c1a2000a-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
private let encryptedMessage = "c1a2000b-3b4c-4d5e-9f6a-7b8c9d0e1f2a"
private let alice = "07246bc8f78db933d4c0ffe263257f6d0f8aee8e"

private func key(_ id: String, _ emails: [String]) -> PGPOwnKey {
    PGPOwnKey(
        id: id, fingerprint: id, emails: emails, armoredPublic: id, armoredPrivate: "", protection: .passphrase)
}

@Suite struct OpenPGP {
    @Test func theBodySaysWhichMessagesAreOpenPGP() async throws {
        let (client, _) = try await signedIn()
        #expect(try await client.body(messageId: signedMessage).pgp == .signed)
        #expect(try await client.body(messageId: encryptedMessage).pgp == .encrypted)
        #expect(try await client.body(messageId: "c1a20001-3b4c-4d5e-9f6a-7b8c9d0e1f2a").pgp == nil)
    }

    @Test func theRawSourceIsTheMessageByteForByte() async throws {
        let (client, _) = try await signedIn()
        let raw = try await client.rawMessage(id: signedMessage)
        #expect(raw == (try FixtureTransport.pgpTestdata("signed.eml")))
    }

    @Test func ownKeysComeEncryptedWithTheirProtection() async throws {
        let (client, _) = try await signedIn()
        let keys = try await client.pgpOwnKeys()
        #expect(keys.count == 1)
        #expect(keys[0].emails == ["bob@example.test"])
        #expect(keys[0].protection == .passphrase)
        #expect(keys[0].armoredPrivate.hasPrefix("-----BEGIN PGP PRIVATE KEY BLOCK-----"))
        #expect(keys[0].created != nil)
    }

    /// The sender's key is asked of the user's own keys and keyring only: `local: true`, never a directory.
    @Test func theSendersKeyIsLookedUpLocally() async throws {
        let (client, transport) = try await signedIn()
        let keys = try await client.pgpLocalKeys(for: "Alice@Example.test")
        #expect(keys.map(\.fingerprint) == [alice])
        #expect(keys.first?.verified == true)
        #expect(transport.lastBody?["local"] as? Bool == true)
        #expect(transport.lastBody?["emails"] as? [String] == ["alice@example.test"])
    }

    @Test func importVerifyAndRemoveAKeyringKey() async throws {
        let (client, _) = try await signedIn()
        let mallory = String(decoding: try FixtureTransport.pgpTestdata("mallory.pub.asc"), as: UTF8.self)
        let added = try await client.addToPgpKeyring(armored: mallory)
        #expect(added.map(\.email) == ["mallory@example.test"])
        #expect(try await client.pgpKeyring().map(\.email) == ["alice@example.test", "mallory@example.test"])

        try await client.setPgpKeyVerified(fingerprint: added[0].fingerprint, true)
        #expect(try await client.pgpKeyring().last?.verified == true)
        try await client.removeFromPgpKeyring(fingerprint: added[0].fingerprint)
        #expect(try await client.pgpKeyring().map(\.email) == ["alice@example.test"])

        await #expect(throws: PlimailError.rejected("invalid_key", message: "Not an OpenPGP public key")) {
            try await client.addToPgpKeyring(armored: "not a key")
        }
    }

    @Test func theKdfSaltForALoginKey() async throws {
        let (client, _) = try await signedIn()
        #expect(try await client.pgpKdfSalt() == "q83vEjRWeJq83vEjRWeJqw==")
    }

    @Test func aSignatureOverAPartOfADecryptedMessageIsPartial() {
        #expect(PGPVerdict(state: "none", fingerprint: nil, senderKeys: [], partly: true) == .partial)
        // The signature of the OpenPGP message itself covers everything.
        #expect(PGPVerdict(state: "bad", fingerprint: nil, senderKeys: [], partly: true) == .bad)
        #expect(PGPVerdict(state: "good", fingerprint: "a", senderKeys: [], partly: true) == .good)
    }

    @Test func theVerdictWeighsTheTrustInTheKey() {
        let keys = [
            PGPSenderKey(fingerprint: "AAAA", armored: "", verified: true),
            PGPSenderKey(fingerprint: "bbbb", armored: "", verified: false),
        ]
        #expect(PGPVerdict(state: "good", fingerprint: "aaaa", senderKeys: keys) == .verified)
        #expect(PGPVerdict(state: "good", fingerprint: "BBBB", senderKeys: keys) == .good)
        #expect(PGPVerdict(state: "good", fingerprint: "cccc", senderKeys: keys) == .good)
        #expect(PGPVerdict(state: "bad", fingerprint: "aaaa", senderKeys: keys) == .bad)
        #expect(PGPVerdict(state: "unknownKey", fingerprint: nil, senderKeys: keys) == .unknown)
        #expect(PGPVerdict(state: "none", fingerprint: nil, senderKeys: keys) == .unsigned)
    }

    @Test func decryptionTriesTheNamedKeysOnly() {
        let keys = [key("k1", ["a@x.test"]), key("k2", ["b@x.test"]), key("k3", ["c@x.test"])]
        let named = decryptionCandidates(keys, named: { $0.id == "k2" }, hiddenRecipient: false, deliveredTo: [])
        #expect(named.map(\.id) == ["k2"])
        let none = decryptionCandidates(keys, named: { _ in false }, hiddenRecipient: false, deliveredTo: ["a@x.test"])
        #expect(none.isEmpty)
    }

    /// A hidden recipient names no key: every key may open it, those of the addresses it went to first.
    @Test func aHiddenRecipientTriesEveryKeyDeliveredFirst() {
        let keys = [key("k1", ["a@x.test"]), key("k2", ["b@x.test"]), key("k3", ["c@x.test"])]
        let all = decryptionCandidates(keys, named: { _ in false }, hiddenRecipient: true, deliveredTo: ["C@x.test"])
        #expect(all.map(\.id) == ["k3", "k1", "k2"])
    }

    @Test func fingerprintsReadInGroupsOfFour() {
        #expect(formatFingerprint("07246bc8f78db933") == "0724 6BC8 F78D B933")
    }
}
