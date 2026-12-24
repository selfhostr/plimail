import Foundation
import Testing

@testable import PlimailPush

@Suite struct PushRenewalTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func due(_ registeredDays: Double?, triedMinutes: Double?) -> Bool {
        PushRenewal.isDue(
            registered: registeredDays.map { now.addingTimeInterval(-$0 * 86_400) },
            tried: triedMinutes.map { now.addingTimeInterval(-$0 * 60) }, now: now)
    }

    @Test func aWeekOldOrMissingRegistrationIsMadeAgain() {
        #expect(!due(1, triedMinutes: 1440))
        #expect(due(7, triedMinutes: 10_080))
        #expect(due(nil, triedMinutes: nil))
    }

    @Test func atMostOneAttemptAnHour() {
        #expect(!due(nil, triedMinutes: 59) && !due(30, triedMinutes: 5))
        #expect(due(nil, triedMinutes: 60))
    }

    @Test func aClockSetBackDoesNotStopIt() {
        #expect(due(-3, triedMinutes: -500))
    }
}
