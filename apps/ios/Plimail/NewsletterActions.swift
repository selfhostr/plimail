import PlimailKit
import SwiftUI

extension MailStore {
    /// The mail a sender asks for, in the composer, from the address that receives theirs. Nothing is sent by it.
    func writeUnsubscribe(mailto: String, accountId: String, recipients: [String]) {
        if let draft = Draft.unsubscribing(mailto: mailto, accountId: accountId, recipients: recipients, identities: identities) {
            write(draft)
            show(String(localized: "Mail prêt : envoyez-le pour terminer."))
        } else {
            show(String(localized: "Ce message n'a pas de lien de désabonnement."), isError: true)
        }
    }

    /// Moves the old mails of a sender once the toast has gone: « Annuler » leaves them where they are.
    func moveOld(of sender: NewsletterSender, toTrash: Bool, model: AppModel) async {
        do {
            let first = try await client.newsletterMessageIds(of: sender, toTrash: toTrash)
            guard !first.isEmpty else { return }
            show(
                toTrash ? String(localized: "Anciens mails mis à la corbeille") : String(localized: "Anciens mails archivés"),
                undo: {},
                commit: { await self.moveAll(of: sender, toTrash: toTrash, first: first, model: model) })
        } catch {
            if let text = model.failure(error) { show(text, isError: true) }
        }
    }

    /// A batch at a time, until the server names none that is new.
    private func moveAll(of sender: NewsletterSender, toTrash: Bool, first: [String], model: AppModel) async {
        var tried = Set<String>()
        var ids = first
        do {
            while !ids.isEmpty {
                tried.formUnion(ids)
                if toTrash {
                    try await client.trash(messageIds: ids)
                } else {
                    _ = try await client.archive(messageIds: ids)
                }
                ids = try await client.newsletterMessageIds(of: sender, toTrash: toTrash).filter { !tried.contains($0) }
            }
            if try await !client.newsletterMessageIds(of: sender, toTrash: toTrash).isEmpty {
                show(String(localized: "Certains anciens mails n'ont pas été déplacés."), isError: true)
            }
        } catch {
            if let text = model.failure(error) { show(text, isError: true) }
        }
        mailChanged()
    }
}
