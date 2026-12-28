import Foundation
import Testing

@testable import PlimailKit

@Suite struct BoundedWaits {
    @Test func aQuickAnswerIsReturned() async {
        let request = Task<Int, any Error> { 7 }
        let answer = await Bounded.answer(of: request, within: .seconds(5))
        #expect((try? answer?.get()) == 7)
    }

    /// The request ends only when told to, after the answer: no clock to compare, however slow the machine.
    @Test(.timeLimit(.minutes(5))) func aSilentRequestGivesNilAtTheLimitAndStaysAlive() async throws {
        let (answers, server) = AsyncStream<Int>.makeStream()
        let request = Task<Int, any Error> {
            for await answer in answers { return answer }
            throw CancellationError()
        }
        let answer = await Bounded.answer(of: request, within: .milliseconds(50))
        #expect(answer == nil)
        server.yield(9)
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
