import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatReadMarkTests {
    private func message(_ seq: String, parent: String? = nil, deleted: Bool = false) -> ChatMessage {
        let gone: Date? = deleted ? Date(timeIntervalSince1970: 1) : nil
        var message = ChatMessage(
            id: "m" + seq, seq: seq, conversationId: "c", authorId: "u2", authorName: "A", text: "x",
            createdAt: Date(timeIntervalSince1970: 0), deletedAt: gone)
        message.parentId = parent
        return message
    }

    private func mark(_ loaded: [ChatMessage]?, last: String?, current: Bool = true) -> ChatReadMark {
        ChatReadMark(
            inFront: true, detached: false, current: current, loaded: loaded, lastMessage: last, lastRead: "8",
            openPost: nil, me: "me")
    }

    @Test func aThreadWithEverythingIsMarkedUpToItsLastMessage() {
        let whole = mark([message("9"), message("10")], last: "10")
        #expect(whole.seq == "10")
        #expect(!whole.readsAgain)
    }

    @Test func nothingIsMarkedWhileANewerMessageIsNotLoaded() {
        let behind = mark([message("9"), message("10")], last: "11")
        #expect(behind.seq == nil)
        #expect(behind.readsAgain)
        // Compared as numbers.
        #expect(mark([message("9")], last: "10").seq == nil)
        // A thread whose first read failed.
        #expect(mark([], last: "10").seq == nil)
        #expect(mark([], last: "10").readsAgain)
        // Read again, the mark follows.
        #expect(mark([message("9"), message("10"), message("11")], last: "11").seq == "11")
    }

    @Test func aThreadThatWasNotReadYetIsLeftToItsScreen() {
        let unread = mark(nil, last: "10", current: false)
        #expect(unread.seq == nil)
        #expect(!unread.readsAgain)
    }

    @Test func aDeletedLastMessageDoesNotHoldTheMarkBack() {
        let gone = mark([message("9"), message("10", deleted: true)], last: "9")
        #expect(gone.seq == "10")
        #expect(!gone.readsAgain)
        // Every message deleted, and a conversation without any.
        #expect(mark([message("9", deleted: true)], last: nil).seq == "9")
        #expect(mark([], last: nil).seq == nil)
        #expect(!mark([], last: nil).readsAgain)
    }

    @Test func anOldPageIsNeitherMarkedNorReplaced() {
        var old = mark([message("3"), message("4")], last: "10", current: false)
        old.detached = true
        #expect(old.seq == nil)
        #expect(!old.readsAgain)
    }

    @Test func aPostsChannelIsReadAgainWithItsListOrOneOfItsPostsOpen() {
        // The list: both posts are in view.
        #expect(mark([message("9"), message("10")], last: "10").seq == "10")
        // A post open: its reply is in view, another post is not.
        var reply = mark([message("8"), message("9", parent: "m8")], last: "9")
        reply.openPost = "m8"
        #expect(reply.seq == "9")
        var other = mark([message("8"), message("9")], last: "9")
        other.openPost = "m8"
        #expect(other.seq == nil)
        #expect(!other.readsAgain)
        // After an absence the channel is read again under the open post too.
        reply.current = false
        #expect(reply.seq == nil)
        #expect(reply.readsAgain)
    }

    @Test func aNewChannelIsMarkedWithNothingUnread() {
        var empty = mark([], last: nil)
        empty.isNew = true
        #expect(empty.seq == "0")
        // All read before the user was put in it.
        var old = mark([message("7"), message("8")], last: "8")
        #expect(old.seq == nil || old.seq == "8")
        old.isNew = true
        #expect(old.seq == "8")
        // Nor before it is read, nor while nobody sees it, nor over an open post.
        var unreadYet = mark(nil, last: nil, current: false)
        unreadYet.isNew = true
        #expect(unreadYet.seq == nil)
        empty.inFront = false
        #expect(empty.seq == nil)
        var post = mark([message("7"), message("9")], last: "9")
        post.isNew = true
        post.openPost = "m7"
        #expect(post.seq == nil)
    }

    @Test func theMarkOfANewChannelIsSaidOnce() {
        var channel = ChatConversation(id: "c", kind: .team, name: "projet", isNew: true)
        #expect(channel.showsNewChannelDot)
        #expect(channel.needsReadMark(upTo: "0"))
        channel.countRead()
        #expect(!channel.showsNewChannelDot)
        #expect(!channel.needsReadMark(upTo: "0"))
    }

    /// The return to the app: the list still says what it said before, the messages of the absence are known to nobody here.
    @Test func afterAnAbsenceTheThreadIsReadAgainBeforeItIsMarked() {
        var freshness = ChatFreshness()
        #expect(!freshness.isCurrent("c"))
        freshness.end("c", freshness.begin())
        #expect(freshness.isCurrent("c"))

        freshness.set(appActive: false)
        freshness.set(appActive: true)
        let back = mark([message("9"), message("10")], last: "10", current: freshness.isCurrent("c"))
        #expect(back.seq == nil)
        #expect(back.readsAgain)

        freshness.end("c", freshness.begin())
        let again = mark([message("9"), message("10"), message("11")], last: "11", current: freshness.isCurrent("c"))
        #expect(again.seq == "11")
        #expect(!again.readsAgain)
    }

    @Test func aReadBegunBeforeOrDuringTheAbsenceDoesNotCount() {
        var freshness = ChatFreshness()
        let before = freshness.begin()
        freshness.set(appActive: false)
        #expect(freshness.begin() == nil)
        freshness.set(appActive: true)
        freshness.end("c", before)
        #expect(!freshness.isCurrent("c"))
        let after = freshness.begin()
        freshness.end("c", after)
        // The old answer comes last: what was read since still counts.
        freshness.end("c", before)
        #expect(freshness.isCurrent("c"))
        // The same state said twice is no absence.
        freshness.set(appActive: true)
        #expect(freshness.isCurrent("c"))
    }

    @Test func underTheLockScreenNothingIsInFront() {
        func front(tab: Bool = true, app: Bool = true, locked: Bool = false) -> Bool {
            ChatSight(tabActive: tab, appActive: app, locked: locked).inFront
        }
        #expect(front())
        #expect(!front(locked: true))
        #expect(!front(tab: false))
        #expect(!front(app: false))

        var covered = mark([message("9"), message("10")], last: "10")
        covered.inFront = front(locked: true)
        #expect(covered.seq == nil)
        #expect(!covered.readsAgain)
        covered.inFront = front(locked: false)
        #expect(covered.seq == "10")
    }
}
