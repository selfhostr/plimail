import Testing

@testable import PlimailKit

@MainActor @Suite struct ActionQueueTests {
    @Test func whatIsAskedMeanwhileIsDoneAfterwardsInOrder() async throws {
        let queue = ActionQueue()
        var done: [String] = []
        await queue.begin("a")
        let later = ["b", "a", "c"].map { row in
            Task { @MainActor in
                await queue.begin(row)
                done.append(row)
                await Task.yield()
                queue.end()
            }
        }
        try await Task.sleep(for: .milliseconds(50))
        #expect(done.isEmpty && queue.isBusy("a") && queue.isBusy("b") && queue.isBusy("c"), "seen as waiting")
        queue.end()
        for task in later { await task.value }
        #expect(done == ["b", "a", "c"] && !queue.isBusy("a") && !queue.isBusy("c"))
        await queue.begin("d")
        #expect(queue.isBusy("d"))
        queue.end()
        #expect(!queue.isBusy("d"))
    }
}
