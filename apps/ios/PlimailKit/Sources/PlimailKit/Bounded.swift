public import Foundation

/// A wait with a limit, for a request that goes on whether or not the screen waits for it.
public enum Bounded {
    /// The result of `request`, or nil when it has not come within `limit`. The request itself is not cancelled: its answer
    /// is still delivered to whoever awaits `request.result` afterwards. (Not a task group: a group does not return before
    /// its children, and a child waiting for another task's result cannot be cancelled.)
    public static func answer<T: Sendable>(
        of request: Task<T, any Error>, within limit: Duration
    ) async -> Result<T, any Error>? {
        await withCheckedContinuation { continuation in
            let once = Once(continuation)
            Task { once.resume(with: await request.result) }
            Task {
                try? await Task.sleep(for: limit)
                once.resume(with: nil)
            }
        }
    }

    /// Lets `work` finish, `limit` at most. It goes on after that.
    public static func finish(within limit: Duration, _ work: @escaping @MainActor () async -> Void) async {
        _ = await answer(of: Task { await work() }, within: limit)
    }

    private final class Once<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<Result<T, any Error>?, Never>?

        init(_ continuation: CheckedContinuation<Result<T, any Error>?, Never>) { self.continuation = continuation }

        func resume(with value: Result<T, any Error>?) {
            let waiting = lock.withLock { () -> CheckedContinuation<Result<T, any Error>?, Never>? in
                defer { continuation = nil }
                return continuation
            }
            waiting?.resume(returning: value)
        }
    }
}
