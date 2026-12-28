import Foundation
import Testing

@testable import PlimailKit

@Suite struct HeldSendTests {
    @Test func aSlowServerIsSaidOnceAt20SecondsAndOnceAtAMinute() {
        #expect(HeldSend.notice(after: 19, said: 0) == nil)
        let first = HeldSend.notice(after: 20, said: 0)
        #expect(first?.text.fr == "Le serveur de mail vérifie le message." && first?.said == 1)
        #expect(HeldSend.notice(after: 40, said: 1) == nil)
        let second = HeldSend.notice(after: 60, said: 1)
        #expect(second?.said == 2 && second?.text.fr.contains("quelques minutes") == true)
        #expect(HeldSend.notice(after: 600, said: 2) == nil)
        #expect([0, 59, 61, 400].map { HeldSend.pause(after: $0) } == [2, 2, 5, 15])
        #expect(HeldSend.watch == 1800)
    }

    @Test func eachStatusHasItsOutcome() {
        let read = { (json: [String: Any]) in HeldSendStatus(json: json) }
        #expect(read(["status": "sending"]) == HeldSendStatus(outcome: nil))
        #expect(read(["status": "sending", "awaitingServer": true]).awaitingServer)
        #expect(read(["status": "pending"]).outcome == nil)
        #expect(read(["status": "sent"]).outcome == .done && read(["status": "cancelled"]).outcome == .done)
        #expect(read(["status": "failed", "error": "Message was rejected"]).outcome == .failed(nil), "the server's English is not shown")
        #expect(read(["status": "failed", "error": "x", "code": "smtp_disabled"]).outcome == .failed(SendFailure.reason("smtp_disabled")))
        // It may have left: the composer does not open again on it.
        #expect(read(["status": "failed", "error": "x", "code": "check_sent"]).outcome == .unknown)
        #expect(read(["status": "lost"]).outcome == .failed(nil))
        #expect(read(["status": "unknown"]).outcome == .unknown)
        #expect(read(["status": "failed", "error": "x", "code": "check_sent"]).checkSent && !read(["status": "unknown"]).checkSent)
    }
}
