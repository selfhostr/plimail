import Foundation
import Testing

@testable import PlimailKit

/// The lock cannot be walked around: an app that was covered and never unlocked stays covered for a cold start, whatever
/// the delay, and the clock cannot be set to open it.
@Suite struct LockBypass {
    private let settings = LockSettings(hasPin: true, minutes: 20)

    private func source(_ name: String) throws -> String {
        try String(
            contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent(name),
            encoding: .utf8)
    }

    @Test func aDepartureMadeWhileLockedIsNotRecorded() {
        #expect(!LockOnReturn.recordsDeparture(locked: true))
        #expect(LockOnReturn.recordsDeparture(locked: false))
    }

    @Test func aColdStartAfterALockedAppIsLockedWhateverTheDelay() {
        let seconds = Departure().away()
        let away = LockOnReturn.awayAtLaunch(departure: Departure(), lockedWhenClosed: true)
        #expect(seconds < 5)
        #expect(away == .infinity)
        #expect(LockOnReturn.coversAtLaunch(kept: settings, away: away))
    }

    @Test func anUnlockedAppKeepsTheDelay() {
        let away = LockOnReturn.awayAtLaunch(departure: Departure(), lockedWhenClosed: false)
        #expect(away < 5)
        #expect(!LockOnReturn.coversAtLaunch(kept: settings, away: away))
    }

    @Test func noDepartureAtAllLocks() {
        #expect(LockOnReturn.awayAtLaunch(departure: nil, lockedWhenClosed: false) == .infinity)
    }

    @Test func aClockSetBackOrForwardLocks() {
        let left = Departure(date: Date(), instant: ContinuousClock.now)
        // The wall clock set back an hour: the two clocks disagree.
        #expect(left.away(date: Date().addingTimeInterval(-3_600), instant: ContinuousClock.now) == .infinity)
        // Set forward by a day while the phone was away a few seconds.
        #expect(left.away(date: Date().addingTimeInterval(86_400), instant: ContinuousClock.now) == .infinity)
        // A negative absence (the instant before the departure) locks.
        let future = Departure(date: Date(), instant: ContinuousClock.now.advanced(by: .seconds(100)))
        #expect(future.away() == .infinity)
    }

    @Test func theAppFollowsTheRule() throws {
        let text = try source("Plimail/AppModel.swift")
        #expect(text.contains("LockOnReturn.recordsDeparture(locked: locked)"), "didLeave asks before writing")
        #expect(text.contains("awayAtLaunch(departure: departure(), lockedWhenClosed:"), "launches count the marker")
        #expect(!text.contains("departure()?.away() ?? .infinity"), "no launch counts the departure alone")
        #expect(text.contains("forKey: Self.lockedKey"), "the lock is kept on the device")
    }
}
