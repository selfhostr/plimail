import Foundation
import Testing

@testable import PlimailKit

@Suite struct EmojiOnlyTests {
    @Test func countsGraphemes() {
        #expect(EmojiOnly.count("😀") == 1)
        #expect(EmojiOnly.count("😀😀 😀") == 3)
        #expect(EmojiOnly.count("👍🏽") == 1)  // skin tone
        #expect(EmojiOnly.count("👨‍👩‍👧‍👦") == 1)  // ZWJ family
        #expect(EmojiOnly.count("🇨🇭🇫🇷") == 2)  // flags
        #expect(EmojiOnly.count("1️⃣") == 1)  // keycap
        #expect(EmojiOnly.count("#️⃣") == 1)
        #expect(EmojiOnly.count("❤️") == 1)  // selector
        #expect(EmojiOnly.count("🏴󠁧󠁢󠁥󠁮󠁧󠁿") == 1)  // tag sequence
        #expect(EmojiOnly.count("  😀\n🎉  ") == 2)
    }

    @Test func rejectsText() {
        #expect(EmojiOnly.count("") == nil)
        #expect(EmojiOnly.count("   ") == nil)
        #expect(EmojiOnly.count("hello") == nil)
        #expect(EmojiOnly.count("hi 😀") == nil)
        #expect(EmojiOnly.count("😀!") == nil)
        #expect(EmojiOnly.count("123") == nil)
        #expect(EmojiOnly.count("#") == nil)
        #expect(EmojiOnly.count("*") == nil)
        #expect(EmojiOnly.count("©") == nil)
        #expect(EmojiOnly.count("™") == nil)
        #expect(EmojiOnly.count("\u{1F1E8}") == nil)  // a lone regional indicator
        #expect(EmojiOnly.count("❤\u{FE0E}") == nil)  // text selector
        #expect(EmojiOnly.count("😀a\u{0301}") == nil)
    }

    @Test func sizes() {
        let one = "😀"
        #expect(EmojiOnlySize.of(one) == .veryLarge)
        #expect(EmojiOnlySize.of(String(repeating: one, count: 3)) == .veryLarge)
        #expect(EmojiOnlySize.of(String(repeating: one, count: 4)) == .large)
        #expect(EmojiOnlySize.of(String(repeating: one, count: 10)) == .large)
        #expect(EmojiOnlySize.of(String(repeating: one, count: 11)) == nil)
        #expect(EmojiOnlySize.of("ok 😀") == nil)
        #expect(EmojiOnlySize.of(String(repeating: "😀", count: 500)) == nil)
    }

    @Test func liveArrivalsAreTakenOnceAndExpire() {
        var arrivals = LiveArrivals(window: 8)
        let start = Date(timeIntervalSince1970: 1000)
        arrivals.note("a", at: start)
        arrivals.note("b", at: start)
        let first = arrivals.take("a", at: start.addingTimeInterval(2))
        let again = arrivals.take("a", at: start.addingTimeInterval(3))
        let late = arrivals.take("b", at: start.addingTimeInterval(20))
        let unknown = arrivals.take("never", at: start)
        #expect(first)
        #expect(!again)
        #expect(!late)
        #expect(!unknown)
    }
}
