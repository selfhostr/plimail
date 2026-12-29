import Foundation
import Testing

@testable import PlimailKit

@Suite struct FolderRulesTests {
    private func box(_ path: String, _ role: Mailbox.Role = .other, delimiter: String? = "/") -> Mailbox {
        Mailbox(id: path, accountId: "a", path: path, name: path.split(separator: "/").last.map(String.init) ?? path, role: role, delimiter: delimiter)
    }

    private var inbox: Mailbox { box("INBOX", .inbox) }
    private var sent: Mailbox { box("Sent", .sent) }
    private var projets: Mailbox { box("Projets") }
    private var salle: Mailbox { box("Projets/Salle") }
    private var archives: Mailbox { box("Archives", .archive) }
    private var list: [Mailbox] { [inbox, sent, projets, salle, archives] }

    @Test func inboxAndSpecialFoldersAreNotOursToChange() {
        #expect(!FolderRules.isOwn(inbox))
        #expect(!FolderRules.isOwn(sent))
        #expect(!FolderRules.isOwn(archives))
        #expect(FolderRules.isOwn(projets))
    }

    @Test func aFolderGoesUnderAnotherNotIntoItselfNotWhereItIsNotOntoATakenName() {
        #expect(FolderRules.check(list, projets, to: "Archives") == .ok)
        #expect(FolderRules.check(list, projets, to: "Projets/Salle") == .intoItself)
        #expect(FolderRules.check(list, projets, to: "Projets") == .intoItself)
        #expect(FolderRules.check(list, projets, to: nil) == .same)
        #expect(FolderRules.check(list, salle, to: "Projets") == .same)
        #expect(FolderRules.check(list, salle, to: nil) == .ok)
        #expect(FolderRules.check(list + [box("Archives/Salle")], salle, to: "Archives") == .exists)
    }

    @Test func aSpecialFolderOrOneHoldingItIsProtected() {
        #expect(FolderRules.check(list, sent, to: "Projets") == .protected)
        #expect(FolderRules.check(list + [box("Projets/Corbeille", .trash)], projets, to: "Archives") == .protected)
    }

    @Test func aServerWithoutADelimiterHasNoHierarchy() {
        let flat = [box("INBOX", .inbox, delimiter: nil), box("A", delimiter: nil), box("B", delimiter: nil)]
        #expect(FolderRules.check(flat, flat[1], to: "B") == .noHierarchy)
    }

    @Test func whereAFolderGoesBackTo() {
        #expect(FolderRules.currentParent(list, projets) == nil)
        #expect(FolderRules.currentParent(list, salle) == "Projets")
        // Courier keeps every folder under INBOX: the top of the account is INBOX itself.
        let courier = [
            box("INBOX", .inbox, delimiter: "."), box("INBOX.A", delimiter: "."), box("INBOX.A.B", delimiter: "."),
        ]
        #expect(FolderRules.currentParent(courier, courier[1]) == nil)
        #expect(FolderRules.currentParent(courier, courier[2]) == "INBOX.A")
    }

    @Test func subfoldersAtAnyDepth() {
        #expect(FolderRules.subfolders(list, of: projets) == 1)
        #expect(FolderRules.subfolders(list, of: salle) == 0)
    }

    @Test func namesAreRequiredShortAndWithoutControlCharacters() {
        #expect(FolderRules.nameError("   ") == .empty)
        #expect(FolderRules.nameError(String(repeating: "x", count: 256)) == .tooLong)
        #expect(FolderRules.nameError("a\u{07}b") == .invalid)
        #expect(FolderRules.nameError(" Projets/2027 ") == nil)
    }
}

struct PromotionsFolderTests {
    private func folder(_ path: String, role: Mailbox.Role = .other, delimiter: String = "/") -> Mailbox {
        Mailbox(id: path, accountId: "a", path: path, name: path, role: role, delimiter: delimiter)
    }

    @Test func aPromotionsFolderAtTheTopComesRightAfterTheSpecialOnes() {
        #expect(FolderRules.isPromotions(folder("promotions")))
        #expect(FolderRules.isPromotions(folder("INBOX.Promotions", delimiter: ".")))
        #expect(!FolderRules.isPromotions(folder("Work/Promotions")))
        #expect(!FolderRules.isPromotions(folder("Promotions", role: .junk)))
        let list = [folder("Alpha"), folder("Promotions"), folder("Trash", role: .trash)]
        #expect(list.sorted { FolderRules.displayRank($0) < FolderRules.displayRank($1) }.map(\.path) == ["Trash", "Promotions", "Alpha"])
    }

    @Test func theProviderSortsWhileSortingIsOffAndTheFolderHoldsMailPlimailDidNotFile() {
        var account = PromotionsState.Account(id: "a", folder: "Promotions", total: 2)
        #expect(account.sortedByProvider)
        #expect(PromotionsState(accounts: [account]).isPromotions(folder: "Promotions", accountId: "a"))
        account.filed = 1
        #expect(!account.sortedByProvider)
        account.filed = 0
        account.mode = .on
        #expect(!account.sortedByProvider)
    }
}
