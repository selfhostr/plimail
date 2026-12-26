import Foundation
public import Observation

/// The actions of a list, one at a time in the order they were asked: one tapped while another runs waits for its turn instead
/// of being lost. A row shows that it is `busy` from the tap on.
@MainActor @Observable
public final class ActionQueue {
    /// The rows with an action running (the first) or waiting.
    private var rows: [String] = []
    @ObservationIgnored private var isRunning = false
    @ObservationIgnored private var turns: [CheckedContinuation<Void, Never>] = []

    public init() {}

    public func isBusy(_ row: String) -> Bool { rows.contains(row) }

    /// Returns when it is the turn of this one; `end` once it is done.
    public func begin(_ row: String) async {
        rows.append(row)
        guard isRunning else { return isRunning = true }
        await withCheckedContinuation { turns.append($0) }
    }

    public func end() {
        if !rows.isEmpty { rows.removeFirst() }
        // The turn goes from one to the next: nobody can slip in between.
        if turns.isEmpty { isRunning = false } else { turns.removeFirst().resume() }
    }
}
