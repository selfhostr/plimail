import Foundation
import Testing

@testable import PlimailKit

private let own = "me@example.org"

private func mail(
    _ id: String, minute: Int, thread: String? = nil, role: ConversationInfo.Role = .folder, read: Bool = true,
    count: Int = 0, more: Bool = false, account: String = "a"
) -> MessageSummary {
    MessageSummary(
        id: id, accountId: account, subject: id, fromName: nil, fromEmail: nil,
        date: Date(timeIntervalSince1970: Double(minute) * 60), snippet: nil, isRead: read,
        conversation: thread.map {
            ConversationInfo(threadId: $0, count: count, subject: "Sujet \($0)", role: role, more: more)
        })
}

/// A conversation of nine: the five newest read, two older unread, two old read ones, and the user's reply among them.
private func long(read: Bool = true) -> [MessageSummary] {
    (0..<9).map { n in
        mail("m\(n)", minute: 100 - n, thread: "T", role: n == 2 ? .sent : .folder, read: n == 6 || n == 7 ? false : read, count: 9)
    }
}

private func ids(_ entries: [ListEntry]) -> [String] { entries.map(\.id) }

@Suite struct Frames {
    @Test func aConversationIsAFrameNewestMailFirstAndAMailAloneIsARow() {
        let rows = [
            mail("alone", minute: 50),
            mail("old", minute: 10, thread: "T", count: 3),
            mail("new", minute: 40, thread: "T", count: 3),
            mail("reply", minute: 20, thread: "T", role: .sent, count: 3),
            mail("other", minute: 5),
        ]
        let entries = ConversationLayout.build(rows)
        // The frame sits where its first row is; the rows of the frame are newest first, the reply among them.
        #expect(ids(entries) == ["alone", "head:a|T", "new", "reply", "old", "other"])
        guard case .head(let frame) = entries[1] else { Issue.record("a header"); return }
        #expect(frame.subject == "Sujet T")
        #expect(frame.count == 3)
        #expect(frame.mailIds == ["new", "old"], "the sent reply is not one of the folder's mails")
        if case .member(_, _, let last) = entries[4] { #expect(last) } else { Issue.record("the last member") }
        if case .member(_, _, let last) = entries[2] { #expect(!last) } else { Issue.record("a member") }
    }

    @Test func aConversationWithOneListedMailAndNothingElseIsAPlainRow() {
        let entries = ConversationLayout.build([mail("one", minute: 1, thread: "T", count: 1)])
        #expect(entries == [.mail(mail("one", minute: 1, thread: "T", count: 1))])
    }

    @Test func aConversationOfSentRepliesAloneShowsNothing() {
        let entries = ConversationLayout.build([mail("r", minute: 1, thread: "T", role: .sent, count: 2)])
        #expect(entries.isEmpty)
    }

    @Test func aServerThatSendsNoConversationLeavesTheListFlat() {
        let rows = [mail("a", minute: 3), mail("b", minute: 2), mail("c", minute: 1)]
        #expect(ids(ConversationLayout.build(rows)) == ["a", "b", "c"])
    }

    @Test func theSameThreadInTwoAccountsIsTwoFrames() {
        let rows = [
            mail("a1", minute: 9, thread: "T", count: 2, account: "a"), mail("b1", minute: 8, thread: "T", count: 2, account: "b"),
            mail("a2", minute: 7, thread: "T", count: 2, account: "a"), mail("b2", minute: 6, thread: "T", count: 2, account: "b"),
        ]
        #expect(ids(ConversationLayout.build(rows)) == ["head:a|T", "a1", "a2", "head:b|T", "b1", "b2"])
    }
}

@Suite struct LongConversations {
    @Test func theFiveNewestAndTheUnreadOnesShowTheRestSitsBehindOneRow() {
        let entries = ConversationLayout.build(long())
        // m0..m4 (the newest five, m2 the reply), m6 and m7 unread; m5 and m8 fold away.
        #expect(ids(entries) == ["head:a|T", "m0", "m1", "m2", "m3", "m4", "m6", "m7", "more:a|T"])
        if case .more(_, let hidden) = entries.last { #expect(hidden == 2) } else { Issue.record("more") }
    }

    @Test func oneHiddenRowIsShownInsteadOfTheRowThatHidesIt() {
        let rows = (0..<6).map { mail("m\($0)", minute: 100 - $0, thread: "T", count: 6) }
        #expect(ids(ConversationLayout.build(rows)).count == 7, "header and six rows, no « Voir »")
    }

    @Test func theHeaderTakesTheMailsBehindVoirLesAutresToo() {
        let entries = ConversationLayout.build(long())
        guard case .head(let frame) = entries[0] else { Issue.record("a header"); return }
        #expect(frame.mailIds.count == 8, "nine mails, one a sent reply")
        #expect(frame.mailIds.contains("m5") && frame.mailIds.contains("m8"), "the folded ones are in")
        #expect(!frame.mailIds.contains("m2"), "the reply is out")
        #expect(frame.unread == 2)
    }

    @Test func openingTheRestShowsEveryMail() {
        let entries = ConversationLayout.build(long(), expanded: ["a|T"])
        #expect(ids(entries).count == 10)
        #expect(!ids(entries).contains("more:a|T"))
    }

    /// A row read after it was drawn must not fold away: the next tap or swipe would land on another mail.
    @Test func aRowAlreadyDrawnStaysAfterItIsRead() {
        let before = ConversationLayout.build(long())
        let drawn = Set(before.compactMap { $0.message?.id })
        var rows = long()
        for n in rows.indices where rows[n].id == "m6" || rows[n].id == "m7" { rows[n].isRead = true }
        #expect(!ids(ConversationLayout.build(rows)).contains("m6"), "without the memory it folds")
        let after = ConversationLayout.build(rows, keeping: drawn)
        #expect(ids(after).contains("m6") && ids(after).contains("m7"))
    }

    @Test func aPartialConversationSaysSoAndTheHeaderKeepsItsRealSize() {
        var rows = (0..<4).map { mail("m\($0)", minute: 100 - $0, thread: "T", count: 130, more: true) }
        rows.append(mail("s", minute: 1, thread: "T", role: .sent, count: 130, more: true))
        guard case .head(let frame) = ConversationLayout.build(rows)[0] else { Issue.record("a header"); return }
        #expect(frame.partial)
        #expect(frame.count == 130)
    }
}

@Suite struct Acting {
    /// An open sent reply never joins a group action or a selection.
    @Test func aSentReplyIsNeverSelectableNorInTheHeadersMails() {
        let rows = long()
        #expect(!ConversationLayout.selectable(rows).contains { $0.id == "m2" })
        #expect(ConversationLayout.mails(of: "a|T", in: rows).map(\.id) == ["m0", "m1", "m3", "m4", "m5", "m6", "m7", "m8"])
        #expect(rows.first { $0.id == "m2" }?.isContext == true)
    }

    @Test func aGroupActionTakesTheFolderMailsOfThatConversationOnly() {
        let rows = long() + [mail("x", minute: 3, thread: "U", count: 2), mail("y", minute: 2, thread: "U", count: 2), mail("z", minute: 1)]
        #expect(ConversationLayout.mails(of: "a|U", in: rows).map(\.id) == ["x", "y"])
    }

    /// An undo puts the mails back where they were: in the order of the list, the frame whole.
    @Test func anUndoRestoresTheOrderAndKeepsTheFrameTogether() {
        let before = [mail("alone", minute: 50)] + long() + [mail("other", minute: 5)]
        let archived: Set<String> = ["m0", "m1", "m3", "m4", "m5", "m6", "m7", "m8"]
        let after = before.filter { !archived.contains($0.id) }
        // A page read meanwhile added a mail at the end.
        let current = after + [mail("page2", minute: 1)]
        let restored = ConversationLayout.restoring(archived, from: before, into: current)
        #expect(restored.map(\.id) == before.map(\.id) + ["page2"])
        let entries = ConversationLayout.build(restored)
        #expect(entries.filter { if case .head = $0 { true } else { false } }.count == 1, "one frame, not two")
    }

    @Test func anUndoOfOneMailPutsItBackBetweenItsNeighbours() {
        let before = long()
        let current = before.filter { $0.id != "m3" }
        #expect(ConversationLayout.restoring(["m3"], from: before, into: current).map(\.id) == before.map(\.id))
    }

    @Test func restoringWhatIsAlreadyThereChangesNothing() {
        let before = long()
        #expect(ConversationLayout.restoring(["m3"], from: before, into: before) == before)
    }
}

@Suite struct FeedOfConversations {
    private static let source = MessageFeed.Source(accountId: "a", path: "INBOX")

    /// A reply newer than every mail of the folder must not pull the conversation, or a mail of it, out of its place.
    @Test func aConversationIsPlacedByItsNewestMailOfTheFolderAndStaysTogether() {
        var feed = MessageFeed(sources: [Self.source])
        let page = [
            mail("reply", minute: 100, thread: "T", role: .sent, count: 3), mail("t1", minute: 60, thread: "T", count: 3),
            mail("t2", minute: 10, thread: "T", count: 3), mail("mid", minute: 30), mail("late", minute: 5),
        ]
        feed.add(MessagePage(messages: page, nextCursor: nil), from: Self.source)
        #expect(feed.visible.map(\.id) == ["reply", "t1", "t2", "mid", "late"])
    }

    @Test func twoSourcesMergeByFrameAndNeverInterleaveThem() {
        let a = Self.source
        let b = MessageFeed.Source(accountId: "b", path: "INBOX")
        var feed = MessageFeed(sources: [a, b])
        feed.add(MessagePage(messages: [
            mail("a1", minute: 90, thread: "T", count: 2), mail("a2", minute: 20, thread: "T", count: 2),
        ], nextCursor: nil), from: a)
        feed.add(MessagePage(messages: [mail("b1", minute: 50, account: "b"), mail("b2", minute: 40, account: "b")], nextCursor: nil), from: b)
        #expect(feed.visible.map(\.id) == ["a1", "a2", "b1", "b2"])
    }

    @Test func theFrontierIsTheOldestFrameNotTheOldestMail() {
        var feed = MessageFeed(sources: [Self.source])
        // The page ends with a conversation whose newest folder mail is recent and whose older mails are far back.
        let page = [mail("n", minute: 100), mail("c1", minute: 80, thread: "T", count: 3), mail("c2", minute: 1, thread: "T", count: 3)]
        feed.add(MessagePage(messages: page, nextCursor: "next"), from: Self.source)
        #expect(feed.frontier == Date(timeIntervalSince1970: 80 * 60))
        #expect(feed.visible.map(\.id) == ["n", "c1", "c2"], "the old mail of a frame is not cut off by the frontier")
    }

    /// A mail archived and waiting for its toast must not come back with the next page.
    @Test func aMailWaitingForItsToastDoesNotComeBackWithAPage() {
        var feed = MessageFeed(sources: [Self.source])
        feed.add(MessagePage(messages: [mail("a", minute: 9), mail("b", minute: 8)], nextCursor: "c"), from: Self.source)
        feed.messages.removeAll { $0.id == "b" }
        feed.add(
            MessagePage(messages: [mail("b", minute: 8), mail("c", minute: 7)], nextCursor: nil), from: Self.source,
            excluding: ["b"])
        #expect(feed.visible.map(\.id) == ["a", "c"])
    }
}
