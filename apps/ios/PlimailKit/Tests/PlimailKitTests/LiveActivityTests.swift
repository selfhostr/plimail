import Foundation
import Testing

@testable import PlimailKit

/// The activity signal the app sends over the WebSocket (specs/ws.md#activity).
@Suite struct LiveActivityTests {
    /// A clock the tests move, and what the "socket" received.
    final class Bench: @unchecked Sendable {
        private let lock = NSLock()
        private var time = Date(timeIntervalSince1970: 1_800_000_000)
        private var frames: [[String: Any]] = []

        var now: Date { lock.withLock { time } }
        func advance(_ seconds: TimeInterval) { lock.withLock { time.addTimeInterval(seconds) } }
        var sent: [[String: Any]] { lock.withLock { frames } }
        func receive(_ data: Data) {
            let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            lock.withLock { frames.append(object) }
        }
    }

    private func make(visible: Bool = true, conversationId: String? = nil) -> (LiveActivity, Bench) {
        let bench = Bench()
        return (LiveActivity(visible: visible, conversationId: conversationId, now: { bench.now }), bench)
    }

    @Test func theFrameIsTheContractsWithANullConversation() throws {
        let hidden = try #require(JSONSerialization.jsonObject(with: LiveActivity.frame(.init(visible: false))) as? [String: Any])
        #expect(hidden["type"] as? String == "activity")
        #expect(hidden["visible"] as? Bool == false)
        #expect(hidden["conversationId"] is NSNull)
        let open = try #require(JSONSerialization.jsonObject(with: LiveActivity.frame(.init(visible: true, conversationId: "c1"))) as? [String: Any])
        #expect(open["visible"] as? Bool == true && open["conversationId"] as? String == "c1")
        #expect(Set(open.keys) == ["type", "visible", "conversationId"])
    }

    @Test func theStateGoesFirstWhenTheSocketOpensAndAgainAfterEachReconnection() {
        let (activity, bench) = make(visible: true, conversationId: "c1")
        activity.attach(bench.receive)
        #expect(bench.sent.count == 1 && bench.sent[0]["conversationId"] as? String == "c1")
        activity.detach()
        activity.set(visible: false)
        #expect(bench.sent.count == 1, "nothing goes out without a socket")
        activity.attach(bench.receive)
        #expect(bench.sent.count == 2 && bench.sent[1]["visible"] as? Bool == false, "the state at reconnection")
    }

    @Test func goingToTheFrontOrTheBackIsSentOnceAndASameStateIsNot() {
        let (activity, bench) = make(visible: true)
        activity.attach(bench.receive)
        activity.set(visible: false)
        activity.set(visible: false)
        activity.set(visible: true)
        #expect(bench.sent.map { $0["visible"] as? Bool } == [true, false, true])
    }

    @Test func theOpenConversationChangesAreSentAndLeavingOneSendsNull() {
        let (activity, bench) = make(visible: true)
        activity.attach(bench.receive)
        activity.set(conversationId: .some("c9"))
        activity.set(conversationId: .some("c9"))
        activity.set(conversationId: .some(nil))
        #expect(bench.sent.count == 3)
        #expect(bench.sent[1]["conversationId"] as? String == "c9")
        #expect(bench.sent[2]["conversationId"] is NSNull)
        #expect(activity.signal == .init(visible: true, conversationId: nil))
    }

    @Test func interactionSendsAtMostEvery30Seconds() {
        let (activity, bench) = make(visible: true, conversationId: "c1")
        activity.attach(bench.receive)
        for _ in 0..<10 { activity.interact() }
        #expect(bench.sent.count == 1, "just sent: nothing more")
        bench.advance(29)
        activity.interact()
        #expect(bench.sent.count == 1)
        bench.advance(2)
        activity.interact()
        activity.interact()
        #expect(bench.sent.count == 2, "31 s after the last signal")
        bench.advance(31)
        activity.interact()
        #expect(bench.sent.count == 3)
    }

    @Test func aHiddenAppSendsNothingOnInteractionAndAChangeResetsTheClock() {
        let (activity, bench) = make(visible: false)
        activity.attach(bench.receive)
        bench.advance(120)
        activity.interact()
        #expect(bench.sent.count == 1, "only the state at connection: a hidden app is silent")
        activity.set(visible: true)
        bench.advance(20)
        activity.interact()
        #expect(bench.sent.count == 2, "the change at 0 s counts as the last signal")
        bench.advance(11)
        activity.interact()
        #expect(bench.sent.count == 3)
    }

    @Test func withoutASocketNothingIsSentAndNothingBreaks() {
        let (activity, bench) = make(visible: true)
        activity.interact()
        activity.set(conversationId: .some("c1"))
        #expect(bench.sent.isEmpty)
    }
}
