import Foundation
import Testing

@testable import PlimailKit

@Suite struct EncryptedDraftTests {
    @Test func anEncryptedDraftOpensNoComposer() {
        let message = MessageDetail(
            id: "d", accountId: "a", accountEmail: "alex@example.org", folder: "Drafts", uid: "31", subject: "Sortie", from: nil, to: [],
            date: nil, isRead: true)
        #expect(Draft.opening(message, body: MessageBody(html: nil, text: "", pgp: .encrypted)) == .encrypted)
        guard case .compose(let draft) = Draft.opening(message, body: MessageBody(html: nil, text: "Salut")) else {
            Issue.record("a readable draft opens in the composer")
            return
        }
        #expect(draft.body == "Salut")
        #expect(draft.saved?.uid == 31)
    }

    @Test func theMarkerOfAnEncryptedMailIsNeverShown() {
        var row = MessageSummary(
            id: "m", accountId: "a", subject: nil, fromName: nil, fromEmail: nil, date: nil,
            snippet: "-----BEGIN PGP MESSAGE-----", isRead: true)
        #expect(row.shownSnippet(inDrafts: true) == MailWarning.encryptedDraftPreview.text)
        #expect(row.shownSnippet() == MailWarning.encryptedPreview.text)
        row.snippet = "Bonjour"
        #expect(row.shownSnippet(inDrafts: true) == "Bonjour")
        row.snippet = ""
        #expect(row.shownSnippet() == nil)
    }
}
