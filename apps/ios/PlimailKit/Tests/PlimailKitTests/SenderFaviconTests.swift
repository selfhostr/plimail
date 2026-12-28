import Foundation
import Testing

@testable import PlimailKit

@Suite struct SenderFaviconAnswers {
    @Test func aTransientMissIsWorthAskingAgainAndAPlain404IsNot() {
        #expect(SenderFaviconResult.of(status: 404, missHeader: "transient", data: Data()) == .unavailable)
        #expect(SenderFaviconResult.of(status: 404, missHeader: "not-found", data: Data()) == .missing)
        #expect(SenderFaviconResult.of(status: 404, missHeader: nil, data: Data()) == .missing)
        #expect(SenderFaviconResult.of(status: 400, missHeader: nil, data: Data()) == .missing)
        for status in [401, 429, 500, 502, 503] {
            #expect(SenderFaviconResult.of(status: status, missHeader: nil, data: Data()) == .unavailable)
        }
        #expect(SenderFaviconResult.of(status: 200, missHeader: nil, data: Data([1])) == .image(Data([1])))
    }
}

@Suite struct FaviconMissesRetry {
    let start = Date(timeIntervalSince1970: 1_000_000)

    @Test func aFailureIsAskedAgainAfterAMinuteThenTenMinutes() {
        var misses = FaviconMisses()
        #expect(misses.wait(for: "shop.ch", now: start) == nil)
        misses.record(.unavailable, for: "shop.ch", now: start)
        #expect(misses.wait(for: "shop.ch", now: start) == 60)
        #expect(misses.wait(for: "shop.ch", now: start.addingTimeInterval(61)) == nil)
        let second = start.addingTimeInterval(61)
        misses.record(.unavailable, for: "shop.ch", now: second)
        #expect(misses.wait(for: "shop.ch", now: second) == 600)
        #expect(misses.wait(for: "shop.ch", now: second.addingTimeInterval(601)) == nil)
        misses.record(.unavailable, for: "shop.ch", now: second.addingTimeInterval(601))
        #expect(misses.wait(for: "shop.ch", now: second.addingTimeInterval(601)) == 600)
    }

    @Test func aDefinitiveMissStaysAndAnImageClearsFailures() {
        var misses = FaviconMisses()
        misses.record(.missing, for: "none.ch", now: start)
        #expect(misses.wait(for: "none.ch", now: start.addingTimeInterval(86_400)) == .infinity)
        misses.record(.unavailable, for: "shop.ch", now: start)
        misses.record(.image(Data([1])), for: "shop.ch", now: start)
        #expect(misses.wait(for: "shop.ch", now: start) == nil)
        misses.record(.unavailable, for: "shop.ch", now: start)
        #expect(misses.wait(for: "shop.ch", now: start) == 60)
    }
}
