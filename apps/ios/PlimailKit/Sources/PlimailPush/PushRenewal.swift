public import Foundation

/// When this phone registers for push again by itself (specs/api/push.md, « Keeping a registration alive »). Every launch
/// already does; an app that stays in memory for weeks does it when it comes back to the screen.
public enum PushRenewal {
    /// A registration this old is made again.
    static let age: TimeInterval = 7 * 86_400
    /// At most one attempt an hour, noted before it starts.
    static let pause: TimeInterval = 3_600

    /// `registered`: the last one that worked, nil when there is none; `tried`: the last attempt. A date in the future (the
    /// clock was set back) counts for nothing.
    public static func isDue(registered: Date?, tried: Date?, now: Date = Date()) -> Bool {
        if let tried, tried <= now, now.timeIntervalSince(tried) < pause { return false }
        guard let registered, registered <= now else { return true }
        return now.timeIntervalSince(registered) >= age
    }
}
