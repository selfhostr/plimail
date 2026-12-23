import Foundation
import Testing

@testable import PlimailKit

@Suite struct EmojiAnimationTests {
    @Test func namesAsTheWebWritesThem() {
        #expect(EmojiAnimation.code(of: "😀") == "1f600")
        #expect(EmojiAnimation.code(of: "👍🏽") == "1f44d_1f3fd")
        #expect(EmojiAnimation.code(of: "❤️") == "2764_fe0f")
        #expect(EmojiAnimation.candidates(of: "😀") == ["1f600", "1f600_fe0f"])
        #expect(EmojiAnimation.candidates(of: "❤️") == ["2764_fe0f", "2764"])
        #expect(EmojiAnimation.candidates(of: "❤") == ["2764", "2764_fe0f"])
    }

    @Test func indexGivesTheTurnOfEachFile() {
        let index = EmojiAnimation.Index.parse(Data(#"{"1f600":1000,"2764_fe0f":1500,"bad name":5,"1f601":0,"1f602":"x"}"#.utf8))
        #expect(index.files == ["1f600": 1000, "2764_fe0f": 1500])
        let smile = index.animation(for: "😀")
        #expect(smile == EmojiAnimation.Animation(name: "1f600", turn: 1))
        #expect(smile?.path == "/emoji-anim/1f600.webp")
        #expect(abs((smile?.total ?? 0) - 2.12) < 0.0001)
        // The selector is found with or without it.
        #expect(index.animation(for: "❤️")?.name == "2764_fe0f")
        #expect(index.animation(for: "❤")?.name == "2764_fe0f")
        #expect(index.animation(for: "🎉") == nil)
    }

    @Test func anOlderServerOrGarbageIsTheEmptyIndex() {
        #expect(EmojiAnimation.Index.parse(Data("<html>".utf8)) == .empty)
        #expect(EmojiAnimation.Index.parse(Data("[1,2]".utf8)) == .empty)
        #expect(EmojiAnimation.Index.parse(Data(#"{"1f600":99999}"#.utf8)) == .empty)
        #expect(EmojiAnimation.Index.empty.animation(for: "😀") == nil)
    }

    @Test func nothingMovesWithReducedMotionOrLowPower() {
        #expect(EmojiAnimation.mayPlay(reduceMotion: false, lowPower: false))
        #expect(!EmojiAnimation.mayPlay(reduceMotion: true, lowPower: false))
        #expect(!EmojiAnimation.mayPlay(reduceMotion: false, lowPower: true))
    }

    @Test func theIndexIsKeptAndAFailureWaits() {
        var kept = EmojiAnimationIndex(retryAfter: 300)
        let start = Date(timeIntervalSince1970: 5000)
        #expect(kept.needsFetch(at: start))
        kept.failed(at: start)
        #expect(!kept.needsFetch(at: start.addingTimeInterval(10)))
        #expect(kept.needsFetch(at: start.addingTimeInterval(301)))
        #expect(kept.current == .empty)
        kept.loaded(Data(#"{"1f600":900}"#.utf8))
        #expect(!kept.needsFetch(at: start.addingTimeInterval(9999)))
        #expect(kept.current.animation(for: "😀") != nil)
        kept.reset()
        #expect(kept.needsFetch(at: start))
    }

    @Test func sizesAreTheWebs() {
        #expect(EmojiAnimation.fontSize(.veryLarge) == 48)
        #expect(EmojiAnimation.boxSize(.veryLarge) == 56)
        #expect(EmojiAnimation.fontSize(.large) == 32)
        #expect(EmojiAnimation.boxSize(.large) == 40)
        #expect(EmojiOnly.glyphs("👍🏽 😀\n❤️") == ["👍🏽", "😀", "❤️"])
        #expect(EmojiOnly.glyphs("hi 😀").isEmpty)
    }

    @Test func theLicenceNoticeNamesAuthorLicenceAndChanges() {
        #expect(EmojiAnimation.notice.contains("Google LLC"))
        #expect(EmojiAnimation.notice.contains("CC BY 4.0"))
        #expect(EmojiAnimation.notice.contains("Scaled"))
        #expect(EmojiAnimation.licenceURL.hasSuffix("by/4.0/legalcode"))
    }

    @Test func theWebsLengthLimitCountsUTF16() {
        // 10 families of 11 UTF-16 units each plus spaces stay under the web's 400.
        let family = "👨‍👩‍👧‍👦"
        #expect(EmojiOnlySize.of(Array(repeating: family, count: 10).joined(separator: " ")) == .large)
        #expect(EmojiOnly.count(String(repeating: " ", count: 399) + "😀") == nil)
    }
}
