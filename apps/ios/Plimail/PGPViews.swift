import PlimailKit
import SwiftUI

// What the reader shows of an OpenPGP message (the web's PgpReader.tsx): a banner that says whether it is
// encrypted and what its signature is worth, the prompt for a key's passphrase, and the decrypted text.

/// The banner above the body of a signed or encrypted message.
struct PGPBanner: View {
    let reader: PGPReader
    let unlock: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol)
                .plimailFont(16, weight: .semibold)
                .foregroundStyle(warns ? Color.warningInk : Color.ink)
                .frame(width: 22)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .plimailFont(14, weight: .semibold)
                    .foregroundStyle(warns ? Color.warningInk : Color.ink)
                    .accessibilityIdentifier("pgpTitle")
                if let detail {
                    Text(detail)
                        .plimailFont(13)
                        .foregroundStyle(Color.inkBody)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("pgpDetail")
                }
                if reader.phase == .locked || reader.phase == .failed {
                    Button(action: unlock) {
                        Text(reader.phase == .failed ? String(localized: "Réessayer") : String(localized: "Déverrouiller et lire"))
                            .plimailFont(13, weight: .medium)
                            .foregroundStyle(Color.ink)
                            .padding(.horizontal, 10)
                            .frame(height: 32)
                            .background(Color.lineStrong, in: RoundedRectangle(cornerRadius: 8))
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("pgpUnlockButton")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if reader.phase == .checking || reader.phase == .decrypting {
                ProgressView().controlSize(.small)
            }
        }
        .padding(12)
        .background(
            warns ? Color.warning.opacity(0.12) : Color.surface2, in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pgpBanner")
    }

    private var verdict: PGPVerdict? {
        switch reader.phase {
        case .signed(let verdict): verdict
        case .ready: reader.plainVerdict
        default: nil
        }
    }

    private var warns: Bool {
        verdict == .bad || reader.phase == .failed || reader.phase == .unreadable
    }

    private var symbol: String {
        if reader.isEncrypted { return reader.phase == .ready ? "lock.open" : "lock" }
        switch verdict {
        case .verified, .good: return "checkmark.seal"
        case .bad: return "exclamationmark.triangle"
        default: return "signature"
        }
    }

    private var who: String { reader.sender ?? String(localized: "l'expéditeur") }

    private var title: String {
        if reader.isEncrypted {
            switch reader.phase {
            case .ready:
                return reader.plainVerdict == .unsigned || reader.plainVerdict == .partial
                    ? String(localized: "Chiffré") : String(localized: "Chiffré et signé")
            case .decrypting: return String(localized: "Déchiffrement…")
            default: return String(localized: "Chiffré")
            }
        }
        switch verdict {
        case .verified: return String(localized: "Signature valide, clé vérifiée")
        case .good: return String(localized: "Signature valide")
        case .bad: return String(localized: "Signature invalide")
        case .unknown: return String(localized: "Signature inconnue")
        case .partial: return String(localized: "Signature partielle")
        case .unsigned: return String(localized: "Signé")
        case nil:
            return reader.phase == .unreadable
                ? String(localized: "Impossible de lire le message d'origine.") : String(localized: "Vérification de la signature…")
        }
    }

    private var detail: String? {
        switch reader.phase {
        case .locked: return String(localized: "Ce message est chiffré avec OpenPGP.")
        case .noKey: return String(localized: "Aucune de vos clés ne correspond à ce message.")
        case .failed: return String(localized: "Le message n'a pas pu être déchiffré.")
        case .unreadable: return reader.isEncrypted ? String(localized: "Impossible de lire le message d'origine.") : nil
        case .ready:
            let signature = Self.signatureText(reader.plainVerdict, who: who)
            return [signature, String(localized: "Le message déchiffré est affiché en texte.")]
                .compactMap { $0 }.joined(separator: " ")
        case .signed(let verdict): return Self.signatureText(verdict, who: who)
        case .checking, .decrypting: return nil
        }
    }

    static func signatureText(_ verdict: PGPVerdict, who: String) -> String? {
        switch verdict {
        case .verified: String(localized: "La signature de \(who) correspond au contenu, et vous avez vérifié sa clé.")
        case .good: String(localized: "La signature de \(who) correspond au contenu.")
        case .bad: String(localized: "La signature ne correspond pas au contenu : le message a pu être modifié.")
        case .unknown:
            String(localized: "La clé qui a signé ce message n'est pas dans votre trousseau. Importez-la pour vérifier.")
        case .partial: MailWarning.partlySigned.text
        case .unsigned: nil
        }
    }
}

/// The prompt for a key's passphrase, or for a key the account password protects, that password.
struct PGPUnlockSheet: View {
    let reader: PGPReader
    let client: PlimailClient
    @State private var secret = ""
    @State private var remember = true
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                if let key = reader.asking {
                    Text("Clé de \(key.emails.first ?? formatFingerprint(String(key.fingerprint.suffix(16))))")
                        .plimailFont(14)
                        .foregroundStyle(Color.ink2)
                    Card {
                        SecureField(
                            key.protection == .login
                                ? String(localized: "Mot de passe de votre compte")
                                : String(localized: "Phrase de passe de la clé"),
                            text: $secret
                        )
                        .textContentType(.password)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .plimailFont(16)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 50)
                        .focused($focused)
                        .submitLabel(.go)
                        .onSubmit(submit)
                        .accessibilityIdentifier("pgpPassphraseField")
                    }
                    Toggle(isOn: $remember) {
                        Text("Garder la clé déverrouillée jusqu'au verrouillage de l'app")
                            .plimailFont(14)
                            .foregroundStyle(Color.ink)
                    }
                    .tint(Color.ink)
                    ErrorText(message: reader.unlockError)
                    Button(action: submit) {
                        if reader.unlocking { ProgressView().tint(Color.onPrimary) } else { Text("Déverrouiller") }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(secret.isEmpty || reader.unlocking)
                    .accessibilityIdentifier("pgpUnlockSubmit")
                }
                Spacer()
            }
            .padding(16)
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle("Déverrouiller la clé")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { reader.cancelUnlock() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Color.canvas)
        .interactiveDismissDisabled(reader.unlocking)
        .onAppear { focused = true }
        .hiddenInAppSwitcher()
    }

    private func submit() {
        guard !secret.isEmpty else { return }
        Task { await reader.submit(secret: secret, remember: remember, client: client) }
    }
}

/// Text the app itself read in an OpenPGP message.
struct PGPPlainText: View {
    let text: String

    var body: some View {
        Text(text)
            .plimailFont(15)
            .foregroundStyle(Color.inkBody)
            .lineSpacing(3)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("pgpPlainText")
    }
}

/// The decrypted message: its text, as text (the server never sanitized it, so no HTML is drawn), and its files.
struct PGPPlainView: View {
    let plain: PGPOpened
    @State private var preview: SharedFile?
    @State private var files: [URL] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            PGPPlainText(text: plain.text)
            if !plain.attachments.isEmpty {
                AttachmentCards(
                    attachments: plain.attachments.map {
                        Attachment(part: $0.id, filename: $0.filename, type: $0.mimeType, size: $0.data?.count ?? 0)
                    }
                ) { card in
                    preview = plain.attachments.first { $0.id == card.part }.flatMap(write).map(SharedFile.init)
                }
                .accessibilityIdentifier("pgpAttachments")
            }
        }
        // A shared one stays until the next launch: another app may still be reading it.
        .sheet(item: $preview) { file in FilePreview(url: file.url, onShare: { files.removeAll { file.url.path().hasPrefix($0.path()) } }) }
        // A decrypted file is written only to be shown, protected, and removed when the message is left.
        .onDisappear {
            for url in files { try? FileManager.default.removeItem(at: url) }
            files = []
        }
    }

    private func write(_ file: PGPOpened.File) -> URL? {
        guard let data = file.data else { return nil }
        let folder = FileManager.default.temporaryDirectory
            .appending(path: "decrypted/\(UUID().uuidString)", directoryHint: .isDirectory)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let name = file.filename.replacingOccurrences(of: "/", with: "_")
            let url = folder.appending(path: name.isEmpty ? "piece-jointe" : name, directoryHint: .notDirectory)
            try data.write(to: url, options: [.atomic, .completeFileProtection])
            files.append(folder)
            return url
        } catch {
            return nil
        }
    }
}
