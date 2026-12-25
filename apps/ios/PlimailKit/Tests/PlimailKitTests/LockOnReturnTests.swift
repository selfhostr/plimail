import Foundation
import Testing

@testable import PlimailKit

@Suite struct LockOnReturnDecisions {
    private let pin = LockSettings(hasPin: true, minutes: 5)
    private let away: TimeInterval = 600

    @Test func awayLongEnoughLocks() {
        #expect(LockOnReturn.shouldLock(settings: pin, away: away, locked: false, unlockedSinceReturn: false))
    }

    @Test func notAwayLongEnoughOrWithoutPinDoesNot() {
        #expect(!LockOnReturn.shouldLock(settings: pin, away: 30, locked: false, unlockedSinceReturn: false))
        #expect(!LockOnReturn.shouldLock(settings: LockSettings(hasPin: false, minutes: 5), away: away, locked: false, unlockedSinceReturn: false))
        #expect(!LockOnReturn.shouldLock(settings: pin, away: nil, locked: false, unlockedSinceReturn: false))
    }

    /// Face ID opened the app while the server was slow: the second decision, with the same old departure, must not lock it again.
    @Test func anUnlockMadeWhileTheServerWasAskedIsKept() {
        #expect(!LockOnReturn.shouldLock(settings: pin, away: away, locked: false, unlockedSinceReturn: true))
    }

    /// Nothing was unlocked: the stricter delay the server sent applies.
    @Test func aStricterSettingFromTheServerAppliesWhenNothingWasUnlocked() {
        let before = LockSettings(hasPin: true, minutes: 20)
        let after = LockSettings(hasPin: true, minutes: 5)
        #expect(!LockOnReturn.shouldLock(settings: before, away: away, locked: false, unlockedSinceReturn: false))
        #expect(LockOnReturn.shouldLock(settings: after, away: away, locked: false, unlockedSinceReturn: false))
    }

    @Test func aLaunchCoversTheAppFromTheKeptLockWithoutTheServer() {
        #expect(LockOnReturn.coversAtLaunch(kept: pin, away: .infinity))
        #expect(!LockOnReturn.coversAtLaunch(kept: pin, away: 30))
        #expect(!LockOnReturn.coversAtLaunch(kept: LockSettings(hasPin: false, minutes: 5), away: .infinity))
    }

    /// A failed reading never opens the mail as if there were no PIN: it is asked again until the server says.
    @Test func theLockIsAskedForUntilItIsKnown() async throws {
        let asked = Count()
        let found = try await LockOnReturn.known {
            if asked.next() < 3 { throw URLError(.timedOut) }
            return LockSettings(hasPin: true, minutes: 5)
        } pause: {}
        #expect(found.hasPin && asked.next() == 4)
        await #expect(throws: PlimailError.unauthorized(nil)) {
            try await LockOnReturn.known({ throw PlimailError.unauthorized(nil) }, pause: {})
        }
    }
}

private final class Count: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    func next() -> Int { lock.withLock { value += 1; return value } }
}
