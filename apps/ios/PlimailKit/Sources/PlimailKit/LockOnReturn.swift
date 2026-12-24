public import Foundation

/// When the app comes back to the screen: whether it covers itself with the PIN. Decided twice per return, with the lock
/// the account had last and then with the one the server just sent (a stricter delay applies at once). Between the two
/// the user may have unlocked (Face ID, or the PIN, while the server was slow or silent): that unlock counts, and the
/// second decision must not take it back.
public enum LockOnReturn {
    /// - `away`: how long the app was away; nil when it had not left.
    /// - `locked`: the app is covered already.
    /// - `unlockedSinceReturn`: an unlock was made since this return began.
    public static func shouldLock(
        settings: LockSettings?, away: TimeInterval?, locked: Bool, unlockedSinceReturn: Bool
    ) -> Bool {
        guard let away, !locked, !unlockedSinceReturn else { return false }
        return settings?.locks(after: away) ?? false
    }

    /// A cold start with a kept session: the lock the account had last covers the app at once, without waiting for the
    /// server, so that Face ID is asked for at once.
    public static func coversAtLaunch(kept: LockSettings, away: TimeInterval) -> Bool {
        kept.locks(after: away)
    }

    /// The time away a cold start counts. An app that was covered when it closed was never unlocked: it is covered
    /// again, whatever the delay (the departure written when a covered app went to the home screen is not an absence
    /// of an unlocked app). No departure, or clocks that disagree, is an unknown absence: infinite.
    public static func awayAtLaunch(departure: Departure?, lockedWhenClosed: Bool) -> TimeInterval {
        if lockedWhenClosed { return .infinity }
        return departure?.away() ?? .infinity
    }

    /// Leaving the screen while covered writes no departure: the app is still as locked as when it was opened.
    public static func recordsDeparture(locked: Bool) -> Bool { !locked }
}
