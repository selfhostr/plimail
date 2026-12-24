import Foundation
import Testing

@testable import PlimailKit

@Suite struct BoundedWaits {
    @Test func aQuickAnswerIsReturned() async {
        let request = Task<Int, any Error> { 7 }
        let answer = await Bounded.answer(of: request, within: .seconds(5))
        #expect((try? answer?.get()) == 7)
    }

    @Test func aSilentRequestGivesNilAtTheLimitAndStaysAlive() async throws {
        let request = Task<Int, any Error> {
            try await Task.sleep(for: .milliseconds(400))
            return 9
        }
        let started = ContinuousClock.now
        let answer = await Bounded.answer(of: request, within: .milliseconds(50))
        #expect(answer == nil)
        #expect(ContinuousClock.now - started < .milliseconds(300))
        #expect(try await request.value == 9)
    }

    @Test func aFailureIsReturnedAsOne() async {
        struct Down: Error {}
        let request = Task<Int, any Error> { throw Down() }
        guard case .failure? = await Bounded.answer(of: request, within: .seconds(5)) else {
            Issue.record("expected the failure")
            return
        }
    }
}
