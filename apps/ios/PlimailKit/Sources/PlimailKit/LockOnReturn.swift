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
}
