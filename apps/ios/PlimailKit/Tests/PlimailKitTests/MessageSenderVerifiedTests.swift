import Foundation
import Testing

@testable import PlimailKit

// Whose decoration a mail's sender wears (specs/api/mail-sender-verified.md): only when the server vouches for the sender.

private func row(
    _ verified: Bool?, from: String? = "camille@example.net", conversation: ConversationInfo? = nil
) -> MessageSummary {
    MessageSummary(
        id: "m1", accountId: "a", subject: "s", fromName: "Camille", fromEmail: from, date: nil, snippet: nil, isRead: true,
        conversation: conversation, senderVerified: verified)
}

@Suite struct SenderVerifiedDecoration {
    @Test func onlyAnExactTrueDecorates() {
        #expect(row(true).decorationAddress(inJunk: false, namesRecipients: false) == "camille@example.net")
        #expect(row(false).decorationAddress(inJunk: false, namesRecipients: false) == nil)
        #expect(row(nil).decorationAddress(inJunk: false, namesRecipients: false) == nil)
    }

    @Test func neverInJunkNorForARecipientNorForAnEmptyAddress() {
        #expect(row(true).decorationAddress(inJunk: true, namesRecipients: false) == nil)
        // A Sent or Drafts row, or a row naming who the user's own mail went to.
        #expect(row(true).decorationAddress(inJunk: false, namesRecipients: true) == nil)
        #expect(row(true, from: nil).decorationAddress(inJunk: false, namesRecipients: false) == nil)
        #expect(row(true, from: "  ").decorationAddress(inJunk: false, namesRecipients: false) == nil)
    }

    @Test func theUsersOwnReplyShownAsContextWearsNone() {
        let context = ConversationInfo(threadId: "t", count: 2, subject: nil, role: .sent)
        #expect(row(true, conversation: context).decorationAddress(inJunk: false, namesRecipients: false) == nil)
        let member = ConversationInfo(threadId: "t", count: 2, subject: nil, role: .folder)
        #expect(row(true, conversation: member).decorationAddress(inJunk: false, namesRecipients: false) != nil)
        // Each mail of a conversation answers for its own sender: a verified opener does not carry the others.
        #expect(row(false, conversation: member).decorationAddress(inJunk: false, namesRecipients: false) == nil)
    }

    @Test func aFlagChangeLeavesTheVerdictAlone() {
        var mail = row(true)
        mail.apply(.init(id: "m1", isRead: false, isStarred: true))
        #expect(mail.senderVerified == true)
        var unknown = row(nil)
        unknown.apply(.init(id: "m1", isRead: false))
        #expect(unknown.senderVerified == nil)
    }
}

@Suite struct SenderVerifiedKept {
    private func decoded(_ patch: (inout [String: Any]) -> Void) throws -> MessageSummary {
        var json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(row(nil))) as? [String: Any])
        patch(&json)
        return try JSONDecoder().decode(MessageSummary.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test func aRowKeptByThePreviousVersionStillDecodesAsUnknown() throws {
        let old = try decoded { $0.removeValue(forKey: "senderVerified") }
        #expect(old.senderVerified == nil)
        #expect(old.decorationAddress(inJunk: false, namesRecipients: false) == nil)
        #expect(try decoded { $0["senderVerified"] = NSNull() }.senderVerified == nil)
    }

    @Test func theVerdictSurvivesBeingKept() throws {
        for verdict in [true, false] {
            let again = try JSONDecoder().decode(MessageSummary.self, from: JSONEncoder().encode(row(verdict)))
            #expect(again.senderVerified == verdict)
            #expect(again == row(verdict))
        }
        let unknown = try JSONDecoder().decode(MessageSummary.self, from: JSONEncoder().encode(row(nil)))
        #expect(unknown.senderVerified == nil)
    }

    @Test func aVerdictThatIsNotABooleanIsNotTrustedAsOne() throws {
        // Strings and numbers never decode as true: the row fails to decode rather than being decorated.
        #expect(throws: (any Error).self) { _ = try decoded { $0["senderVerified"] = "true" } }
        #expect(throws: (any Error).self) { _ = try decoded { $0["senderVerified"] = ["x"] } }
    }

    @Test func aMessageDetailKeptBeforeTheFieldStillDecodes() throws {
        var detail = MessageDetail(
            id: "m1", accountId: "a", accountEmail: "a@x", folder: "INBOX", subject: nil, from: nil, to: [], date: nil,
            isRead: true)
        #expect(detail.senderVerified == nil)
        var json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(detail)) as? [String: Any])
        json.removeValue(forKey: "senderVerified")
        #expect(try JSONDecoder().decode(MessageDetail.self, from: JSONSerialization.data(withJSONObject: json)).senderVerified == nil)
        detail.senderVerified = true
        #expect(try JSONDecoder().decode(MessageDetail.self, from: JSONEncoder().encode(detail)).senderVerified == true)
    }
}

/// A search reads Junk too: the folder decides before the verdict, which a mail moved to Junk afterwards keeps.
@Suite struct SenderVerifiedFolder {
    private func box(_ path: String, _ role: Mailbox.Role) -> Mailbox {
        Mailbox(id: path, accountId: "a", path: path, name: path, role: role, unreadCount: 0, totalCount: 0)
    }

    @Test func junkIsToldByRoleThenByName() {
        let boxes = [box("INBOX", .inbox), box("Work", .other), box("Weg", .junk)]
        #expect(FolderRules.isJunk("inbox", in: nil) == false)
        #expect(FolderRules.isJunk("Weg", in: boxes) == true)
        #expect(FolderRules.isJunk("Work", in: boxes) == false)
        for name in ["[Gmail]/Spam", "INBOX.Junk", "Courrier indésirable", "Junk E-mail", "Posta indesiderata"] {
            #expect(FolderRules.isJunk(name, in: nil) == true, "\(name)")
        }
    }

    @Test func aFolderNobodyDescribedIsNotKnownToBeSafe() {
        #expect(FolderRules.isJunk("Weg", in: nil) == nil)
        #expect(FolderRules.isJunk("Weg", in: [box("INBOX", .inbox)]) == nil)
    }

    @Test func theFolderIsKeptWithTheRowAndARowWithoutOneStillDecodes() throws {
        var mail = row(true)
        mail.folder = "Junk"
        var json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(mail)) as? [String: Any])
        #expect(json["folder"] as? String == "Junk")
        json.removeValue(forKey: "folder")
        #expect(try JSONDecoder().decode(MessageSummary.self, from: JSONSerialization.data(withJSONObject: json)).folder == nil)
    }
}
