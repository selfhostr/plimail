public import Foundation

/// Which share the app sends next, and when. What the last try said is kept here, in memory, besides what is on disk: a full
/// disk keeps nothing, and a share nobody can claim says nothing, and neither may be tried again and again without a pause.
public struct ShareSchedule: Sendable {
    private struct Last {
        var failure: ShareFailure
        var tries: Int
        var nextTry: Date
    }

    private var last: [UUID: Last] = [:]
    /// Not before the app wakes again: it could not be claimed, or it was sent and is still there.
    private var aside: Set<UUID> = []
    /// To be tried now, whatever their next time.
    private var nudged: Set<UUID> = []

    public init() {}

    /// The app came back to the front, or the network did: what waits in `jobs` gets one more try.
    public mutating func wake(_ jobs: [ShareJob]) {
        let ids = Set(jobs.map(\.id))
        last = last.filter { ids.contains($0.key) }
        aside = []
        nudged = ids
    }

    /// The user asked for another try, or changed where it goes.
    public mutating func reset(_ id: UUID) {
        last[id] = nil
        aside.remove(id)
    }

    /// The shares of `owner`, as the last try left them. Nothing of another account is ever shown or sent.
    public func waiting(_ jobs: [ShareJob], owner: String) -> [ShareJob] {
        jobs.filter { $0.owner == owner }.map { job in
            guard let last = last[job.id] else { return job }
            var job = job
            job.failure = last.failure
            job.nextTry = max(last.nextTry, job.nextTry ?? .distantPast)
            return job
        }
    }

    /// The share to send now among `waiting`; it is not returned again before its result is known.
    public mutating func next(_ waiting: [ShareJob], at now: Date) -> ShareJob? {
        let found = waiting.first { !aside.contains($0.id) && ShareRetry.isDue($0, at: now, nudged: nudged.contains($0.id)) }
        if let found { nudged.remove(found.id) }
        return found
    }

    public mutating func record(_ result: ShareResult, of id: UUID, at now: Date) {
        switch result {
        case .sent, .notClaimed: aside.insert(id)
        case .kept(let failure):
            let tries = (last[id]?.tries ?? 0) + 1
            let wait = max(ShareRetry.delay(after: tries), failure == .unconfirmed ? ShareDelivery.settle : 0)
            last[id] = Last(failure: failure, tries: tries, nextTry: now.addingTimeInterval(wait))
        }
    }

    /// When the next share of `waiting` is due by itself.
    public func nextTry(_ waiting: [ShareJob]) -> Date? {
        waiting.filter { !aside.contains($0.id) && $0.destination.isChat && $0.failure?.isAutomatic == true }.compactMap(\.nextTry).min()
    }
}
