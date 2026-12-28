import Foundation
import Testing

@testable import PlimailKit

/// The typing signal (specs/api/chat.md#typing): what is sent, when, and who is shown.
@Suite struct ChatTypingTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }
    private func bot(_ prefix: String, enabled: Bool = true) -> ChatBot {
        ChatBot(id: "b", name: "Bot", prefix: prefix, commands: [ChatBotCommand(name: "play", description: "")], online: true, enabled: enabled)
    }

    @Test func theFrameCarriesTheParentOnlyInsideAPost() throws {
        let plain = try #require(JSONSerialization.jsonObject(with: ChatTyping.frame(conversationId: "c1", parentId: nil)) as? [String: Any])
        #expect(Set(plain.keys) == ["type", "conversationId"] && plain["type"] as? String == "typing")
        let reply = try #require(JSONSerialization.jsonObject(with: ChatTyping.frame(conversationId: "c1", parentId: "p1")) as? [String: Any])
        #expect(reply["parentId"] as? String == "p1")
    }

    @Test func onlyWritingInAFocusedMessageOrReplyFieldIsASignal() {
        func signal(
            _ old: String = "a", _ new: String = "ab", focused: Bool = true, editing: Bool = false, newPost: Bool = false
        ) -> Bool {
            ChatTyping.isSignal(old: old, new: new, focused: focused, editing: editing, newPost: newPost, bots: [bot("!")])
        }
        #expect(signal())
        #expect(!signal("a", ""))
        #expect(!signal("a", "  \n"))
        #expect(!signal(focused: false))
        #expect(!signal(editing: true))
        #expect(!signal(newPost: true))
        #expect(!signal("ab", "ab"))
        #expect(!signal("", "!play x"))
        #expect(!signal("", "!"))
        #expect(signal("", "hello !play"))
    }

    @Test func aDisabledBotOrNoPrefixIsNotACommand() {
        #expect(!ChatTyping.isForBot("!play", bots: [bot("!", enabled: false)]))
        #expect(!ChatTyping.isForBot("!play", bots: [bot("")]))
        #expect(ChatTyping.isForBot("  !PLAY x", bots: [bot("!")]))
        #expect(ChatTyping.isForBot("!", bots: [bot("!")]) && ChatTyping.isForBot("!pl", bots: [bot("!")]))
        // Only the prefix in common: an ordinary text, as on the web.
        #expect(!ChatTyping.isForBot("-bonjour", bots: [bot("-")]) && !ChatTyping.isForBot("!!! Attention", bots: [bot("!")]))
    }

    @Test func atMostOneSignalEveryFourSecondsPerTarget() {
        var throttle = TypingThrottle()
        var sent: [String] = []
        func go(_ key: String, _ s: TimeInterval) { throttle.attempt(key: key, now: at(s)) { sent.append("\(key)@\(Int(s))"); return true } }
        go("c1:", 0); go("c1:", 1); go("c1:", 3.9); go("c1:", 4); go("c2:", 4.5); go("c1:p1", 5); go("c1:", 7.9); go("c1:", 8)
        #expect(sent == ["c1:@0", "c1:@4", "c2:@4", "c1:p1@5", "c1:@8"])
    }

    @Test func withoutASocketNothingIsSentNorKeptForLater() {
        var throttle = TypingThrottle()
        var calls = 0
        throttle.attempt(key: "c1:", now: at(0)) { calls += 1; return false }
        throttle.attempt(key: "c1:", now: at(1)) { calls += 1; return true }
        throttle.attempt(key: "c1:", now: at(2)) { calls += 1; return true }
        #expect(calls == 2)
    }

    @Test func aPersonIsShownSevenSecondsAfterTheLastSignal() {
        var typists = ChatTypists()
        typists.note(conversationId: "c1", parentId: nil, userId: "u1", name: "Claire", at: at(0))
        #expect(typists.isTyping(conversationId: "c1", at: at(6.9)))
        #expect(!typists.isTyping(conversationId: "c1", at: at(7)))
        typists.note(conversationId: "c1", parentId: nil, userId: "u1", name: "Claire", at: at(5))
        #expect(typists.isTyping(conversationId: "c1", at: at(11.9)))
        #expect(typists.typists(conversationId: "c1", at: at(5)).count == 1)
        #expect(typists.nextExpiry == at(12))
        let early = typists.prune(at: at(11))
        let late = typists.prune(at: at(12))
        #expect(!early && late)
        #expect(typists.nextExpiry == nil)
    }

    @Test func aMessageOfThatPersonWithTheSameParentRemovesThemAtOnce() {
        var typists = ChatTypists()
        typists.note(conversationId: "c1", parentId: nil, userId: "u1", name: "Claire", at: at(0))
        typists.note(conversationId: "c1", parentId: "p1", userId: "u1", name: "Claire", at: at(0))
        typists.note(conversationId: "c1", parentId: nil, userId: "u2", name: "Théo", at: at(0))
        typists.messageArrived(conversationId: "c1", parentId: "p1", authorId: "u1")
        #expect(!typists.isTyping(conversationId: "c1", parentId: "p1", at: at(1)))
        #expect(typists.typists(conversationId: "c1", at: at(1)).map(\.userId) == ["u1", "u2"])
        typists.messageArrived(conversationId: "c1", parentId: nil, authorId: nil)
        typists.messageArrived(conversationId: "c1", parentId: nil, authorId: "u1")
        #expect(typists.typists(conversationId: "c1", at: at(1)).map(\.userId) == ["u2"])
    }

    @Test func aPostsRepliesAndTheChannelAreSeparate() {
        var typists = ChatTypists()
        typists.note(conversationId: "c1", parentId: "p1", userId: "u1", name: "Claire", at: at(0))
        #expect(!typists.isTyping(conversationId: "c1", at: at(1)))
        #expect(!typists.isTyping(conversationId: "c1", parentId: "p2", at: at(1)))
        #expect(typists.isTyping(conversationId: "c1", parentId: "p1", at: at(1)))
        typists.removeAll()
        #expect(!typists.isTyping(conversationId: "c1", parentId: "p1", at: at(1)))
    }

    @Test func theWordingNamesTwoThenSaysSeveral() {
        #expect(ChatTyping.sentence([]) == nil)
        #expect(ChatTyping.sentence(["Claire"]) == "Claire est en train d’écrire")
        #expect(ChatTyping.sentence(["Claire", "Théo"]) == "Claire et Théo sont en train d’écrire")
        #expect(ChatTyping.sentence(["Claire", "Théo", "Zoé"]) == "Plusieurs personnes sont en train d’écrire")
    }

    @Test func aPersonIsAnnouncedOnceAMinute() {
        var announcer = TypingAnnouncer()
        let claire = ChatTypists.Typist(userId: "u1", name: "Claire", lastAt: t0)
        let theo = ChatTypists.Typist(userId: "u2", name: "Théo", lastAt: t0)
        let a = announcer.fresh([claire], at: at(0))
        let b = announcer.fresh([claire], at: at(10))
        let c = announcer.fresh([claire, theo], at: at(20))
        let d = announcer.fresh([claire, theo], at: at(79))
        let e = announcer.fresh([claire], at: at(80))
        #expect(a == [claire] && b.isEmpty && c == [claire, theo] && d.isEmpty && e == [claire])
    }

    @Test func theSocketFrameIsParsedAndAnOlderServersSilenceChangesNothing() throws {
        let frame = Data(#"{"type":"chat_typing","conversationId":"c1","parentId":null,"userId":"u1","name":"Claire"}"#.utf8)
        #expect(LiveEvent.parse(frame) == .typing(ChatTypingEvent(conversationId: "c1", parentId: nil, userId: "u1", name: "Claire")))
        let reply = Data(#"{"type":"chat_typing","conversationId":"c1","parentId":"p1","userId":"u1","name":"Claire"}"#.utf8)
        #expect(LiveEvent.parse(reply) == .typing(ChatTypingEvent(conversationId: "c1", parentId: "p1", userId: "u1", name: "Claire")))
        #expect(LiveEvent.parse(Data(#"{"type":"chat_typing","conversationId":"c1"}"#.utf8)) == nil)
    }

    @Test func noSocketNoBackgroundNoSend() {
        let activity = LiveActivity(visible: true)
        let frame = ChatTyping.frame(conversationId: "c1", parentId: nil)
        #expect(!activity.sendNow(frame))
        final class Box: @unchecked Sendable { var got = 0 }
        let box = Box()
        activity.attach { _ in box.got += 1 }
        #expect(activity.sendNow(frame) && box.got == 2)
        activity.set(visible: false)
        #expect(!activity.sendNow(frame))
        activity.detach()
        activity.set(visible: true)
        #expect(!activity.sendNow(frame))
    }
}
