import Foundation
import Observation
import PlimailKit

/// Reading an OpenPGP message on the phone, as apps/web/src/pgp/reader.ts does in the browser: the raw source, the
/// sender's keys (the user's own and keyring only, never a directory: asking the sender's domain for their key when
/// the message is opened would tell them it was read), then the signature checked or the message decrypted. The
/// plaintext lives here and nowhere else: not cached, not stored, never sent back.
@MainActor @Observable
final class PGPReader {
    enum Phase: Equatable {
        /// Fetching the source and the keys, or checking the signature.
        case checking
        /// Signed: what the signature says.
        case signed(PGPVerdict)
        /// Encrypted, and no key this app holds open reads it: the user unlocks one.
        case locked
        case decrypting
        /// None of the user's keys is one the message was encrypted to.
        case noKey
        /// The keys did not open it.
        case failed
        case ready
        /// The source could not be fetched or read.
        case unreadable
    }

    private(set) var phase: Phase = .checking
    /// The decrypted message, when `ready`.
    private(set) var plain: PGPOpened?
    /// Of a signed message that shows lines nobody signed: the signed text, in place of the body.
    private(set) var signedText: String?
    /// The signature of the decrypted message.
    private(set) var plainVerdict: PGPVerdict = .unsigned
    /// The key whose passphrase the prompt asks for, while it is open.
    var asking: PGPOwnKey?
    private(set) var unlockError: String?
    private(set) var unlocking = false

    let messageId: String
    let kind: PGPKind
    let sender: String?
    private var analysis: PGPAnalysis?
    private var senderKeys: [PGPSenderKey] = []
    private var candidates: [PGPOwnKey] = []
    private var running = false
    private var answer: CheckedContinuation<PGPUnlockedKey?, Never>?

    init(messageId: String, kind: PGPKind, sender: String?) {
        self.messageId = messageId
        self.kind = kind
        self.sender = sender
    }

    var isEncrypted: Bool { kind == .encrypted || analysis?.isEncrypted == true }

    /// Fetches what the message needs, then verifies it, or decrypts it at once with a key already open.
    func start(client: PlimailClient) async {
        do {
            let raw = try await client.rawMessage(id: messageId)
            let analysis = try await PGPEngine.analyze(raw)
            self.analysis = analysis
            if let sender, !sender.isEmpty {
                senderKeys = (try? await client.pgpLocalKeys(for: sender)) ?? []
            }
            let armored = senderKeys.map(\.armored)
            switch analysis.kind {
            case "signed":
                let v = await PGPEngine.verifyDetached(
                    analysis.signedData ?? Data(), signature: analysis.signature ?? "", keys: armored)
                phase = .signed(PGPVerdict(state: v.state, fingerprint: v.fingerprint, senderKeys: senderKeys))
            case "inlineSigned":
                let v = await PGPEngine.verifyCleartext(analysis.cleartext ?? "", keys: armored)
                signedText = v.text
                phase = .signed(PGPVerdict(state: v.state, fingerprint: v.fingerprint, senderKeys: senderKeys))
            case "partlySigned":
                phase = .signed(.partial)
            case "encrypted", "inlineEncrypted":
                let own = try await client.pgpOwnKeys()
                let recipients = try await PGPEngine.recipients(of: analysis.armored ?? "", raw: raw, keys: own)
                candidates = decryptionCandidates(
                    own, named: { recipients.named.contains($0.id) }, hiddenRecipient: recipients.hidden,
                    deliveredTo: recipients.deliveredTo)
                if candidates.isEmpty {
                    phase = .noKey
                } else if candidates.contains(where: { PGPSession.shared.key($0.fingerprint) != nil }) {
                    await decrypt(client: client, interactive: false)
                } else {
                    phase = .locked
                }
            default:
                // The server said OpenPGP, the source has none the reader can show as such.
                phase = kind == .signed ? .signed(.unsigned) : .unreadable
            }
        } catch is CancellationError {
            return
        } catch {
            phase = .unreadable
        }
    }

    /// Tries the candidate keys in order: one already open is used as it is, any other is asked for when
    /// `interactive`. A hidden recipient may take more than one key.
    func decrypt(client: PlimailClient, interactive: Bool) async {
        guard let armored = analysis?.armored, !running else { return }
        running = true
        defer { running = false }
        phase = .decrypting
        for key in candidates {
            var opened = PGPSession.shared.key(key.fingerprint)
            if opened == nil {
                guard interactive else { continue }
                opened = await ask(key)
                guard opened != nil else {
                    phase = .locked
                    return
                }
            }
            guard let opened else { continue }
            do {
                let result = try await PGPEngine.decrypt(armored, with: opened, senderKeys: senderKeys.map(\.armored))
                plainVerdict = PGPVerdict(
                    state: result.signature.state, fingerprint: result.signature.fingerprint, senderKeys: senderKeys,
                    partly: result.partlySigned == true)
                plain = result
                phase = .ready
                return
            } catch PGPEngineError.code("decryptFailed") {
                continue
            } catch {
                phase = .failed
                return
            }
        }
        phase = interactive ? .failed : .locked
    }

    private func ask(_ key: PGPOwnKey) async -> PGPUnlockedKey? {
        unlockError = nil
        return await withCheckedContinuation { continuation in
            answer = continuation
            asking = key
        }
    }

    /// The prompt's answer: the key opened (kept if `remember`), or an error shown in the prompt.
    func submit(secret: String, remember: Bool, client: PlimailClient) async {
        guard let key = asking, !unlocking else { return }
        unlocking = true
        defer { unlocking = false }
        unlockError = nil
        do {
            let salt = key.protection == .login ? try await client.pgpKdfSalt() : nil
            let opened = try await PGPEngine.unlock(key, secret: secret, salt: salt)
            if remember { PGPSession.shared.remember(opened) }
            asking = nil
            answer?.resume(returning: opened)
            answer = nil
        } catch PGPEngineError.code("wrongPassphrase") {
            unlockError = key.protection == .login
                ? String(localized: "Ce mot de passe n'ouvre pas la clé.")
                : String(localized: "Cette phrase de passe n'ouvre pas la clé.")
        } catch {
            unlockError = String(localized: "Impossible de déverrouiller la clé. Réessayez dans un instant.")
        }
    }

    /// The prompt was closed.
    func cancelUnlock() {
        asking = nil
        answer?.resume(returning: nil)
        answer = nil
    }
}
