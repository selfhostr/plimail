import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatActionsTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func me(admin: Bool = false, actions: Bool = true) -> ChatMe {
        ChatMe(
            org: ChatOrg(id: "o", name: "Lac"), role: admin ? "admin" : "member", userId: "u1",
            features: ChatFeatures(conversationActions: actions))
    }

    private func team(creator: String = "u2", bots: Bool? = nil) -> ChatConversation {
        ChatConversation(id: "c", kind: .team, name: "ops", createdBy: creator, bots: bots)
    }

    private let direct = ChatConversation(id: "d", kind: .direct, name: "x")

    private func written(
        by author: String?, unread: Int = 0, mentioned: Bool = false, bots: Bool? = nil
    ) -> ChatConversation {
        ChatConversation(
            id: "c", kind: .team, name: "ops", unread: unread, mentioned: mentioned,
            lastMessage: ChatLastMessage(seq: "4", authorId: author, authorName: "x", excerpt: "t", createdAt: now), bots: bots)
    }

    @Test func whoMayLeaveOrDelete() {
        #expect(ChatConversationActions.removals(for: team(), me: me()) == [.leaveChannel])
        #expect(ChatConversationActions.removals(for: team(creator: "u1"), me: me()) == [.leaveChannel, .deleteChannel])
        #expect(ChatConversationActions.removals(for: team(), me: me(admin: true)) == [.deleteChannel])
        #expect(ChatConversationActions.removals(for: direct, me: me()) == [.deleteDirect])
        #expect(ChatConversationActions.removals(for: team(creator: "u1", bots: true), me: me(admin: true)) == [])
        #expect(ChatConversationActions.removals(for: direct, me: nil) == [])
    }

    @Test func anOlderServerOnlyDeletesChannels() {
        #expect(ChatConversationActions.removals(for: direct, me: me(actions: false)) == [])
        #expect(ChatConversationActions.removals(for: team(), me: me(actions: false)) == [])
        #expect(ChatConversationActions.removals(for: team(creator: "u1"), me: me(actions: false)) == [.deleteChannel])
    }

    @Test func markUnreadOnlyAfterSomeoneElseAndWithNothingUnread() {
        #expect(ChatConversationActions.mayMarkUnread(written(by: "u2"), me: me()))
        // A webhook's message has no author.
        #expect(ChatConversationActions.mayMarkUnread(written(by: nil), me: me()))
        #expect(!ChatConversationActions.mayMarkUnread(written(by: "u1"), me: me()))
        #expect(!ChatConversationActions.mayMarkUnread(written(by: "u2", unread: 1), me: me()))
        #expect(!ChatConversationActions.mayMarkUnread(written(by: "u2", mentioned: true), me: me()))
        #expect(!ChatConversationActions.mayMarkUnread(written(by: "u2", bots: true), me: me()))
        #expect(!ChatConversationActions.mayMarkUnread(written(by: "u2"), me: me(actions: false)))
        #expect(!ChatConversationActions.mayMarkUnread(team(), me: me()), "no message")
    }

    @Test func aMarkedUnreadShowsAtOnceAndStaysQuietWhenMuted() {
        var loud = written(by: "u2")
        loud.countUnread()
        #expect(loud.unread == 1 && loud.holdsUnread)
        var muted = written(by: "u2")
        muted.notifications = .off
        muted.countUnread()
        #expect(muted.unread == 0 && muted.hasNew == true)
    }

    /// The thread marked unread is read again when the user opens it, though the phone had read further.
    @Test func aMarkedUnreadIsReadAgainOnOpening() {
        var conversation = written(by: "u2")
        conversation.lastReadSeq = "4"
        #expect(!conversation.needsReadMark(upTo: "4"))
        conversation.countUnread()
        #expect(conversation.needsReadMark(upTo: "4"))
    }

    @Test func theFeatureDecodesAndAbsentMeansNo() throws {
        let decoder = ChatCoding.decoder()
        #expect(try decoder.decode(ChatFeatures.self, from: Data(#"{"conversationActions":true}"#.utf8)).conversationActions)
        #expect(try !decoder.decode(ChatFeatures.self, from: Data("{}".utf8)).conversationActions)
    }

    @Test func whatWasClearedElsewhereLeavesTheThreadAndWhatJustArrivedStays() {
        func message(_ id: String, _ seq: String) -> ChatMessage {
            ChatMessage(id: id, seq: seq, conversationId: "d", authorId: "u2", authorName: "x", text: "t", createdAt: now)
        }
        let old = message("old", "1")
        let new = message("new", "3")
        let live = message("live", "4")
        let kept = ChatThread.withoutCleared([old, new, live], before: ["old"], page: [new])
        #expect(kept.map(\.id) == ["new", "live"])
        #expect(ChatThread.withoutCleared([old], before: ["old"], page: []).isEmpty)
    }
}
