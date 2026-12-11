import Foundation
import Testing

@testable import PlimailPush

/// Which layer a push asks for, and what happens when it cannot be opened: no CryptoKit, so this runs on Linux too.
/// The X-Wing frame is the one packages/push seals (XWingVectors.swift); the opener stands in for XWingPush.
@Suite struct PushFrames {
    private static let json = Data(#"{"v":1,"type":"new_mail"}"#.utf8)

    @Test func jsonIsTheRFC8291OnlyPayload() throws {
        #expect(PushFrame.parse(Self.json) == .json(Self.json))
        #expect(try PushFrame.payload(Self.json, openXWing: nil) == Self.json)
    }

    @Test func theInstancesXWingFrameSplitsIntoEncapsulationAndSealedJSON() throws {
        let frame = XWingVectors.frame
        guard case .xwing(let encapsulated, let sealed) = try #require(PushFrame.parse(frame)) else {
            Issue.record("not an X-Wing frame")
            return
        }
        #expect(frame.first == PushFrame.xwingV1)
        #expect(encapsulated == frame.subdata(in: 1..<1121))
        #expect(sealed.count == Data(XWingVectors.plaintext.utf8).count + PushFrame.tagSize)
        #expect(encapsulated + sealed == frame.dropFirst())
    }

    @Test func anXWingFrameGoesToTheOpenerWhichGivesTheJSON() throws {
        var seen: (Data, Data)?
        let json = try PushFrame.payload(XWingVectors.frame) { encapsulated, sealed in
            seen = (encapsulated, sealed)
            return Self.json
        }
        #expect(json == Self.json)
        #expect(seen?.0.count == PushFrame.encapsulationSize)
        #expect(seen?.1.count == XWingVectors.frame.count - 1 - PushFrame.encapsulationSize)
    }

    @Test func withoutAnOpenerOrWhenItFailsTheXWingFrameGivesNoPayload() {
        #expect(throws: PushOpenFailure.xwingUnavailable) { try PushFrame.payload(XWingVectors.frame, openXWing: nil) }
        struct Broken: Error {}
        #expect(throws: PushOpenFailure.xwingFailed) {
            try PushFrame.payload(XWingVectors.frame) { _, _ in throw Broken() }
        }
    }

    @Test func aLaterVersionAFrameCutShortOrNothingIsAnUnknownFormat() {
        var later = XWingVectors.frame
        later[later.startIndex] = 2
        let short = XWingVectors.frame.prefix(1 + PushFrame.encapsulationSize + PushFrame.tagSize - 1)
        for plain in [later, short, Data(), Data("watermelon".utf8), Data(" {}".utf8)] {
            #expect(PushFrame.parse(plain) == nil)
            #expect(throws: PushOpenFailure.unknownFormat) { try PushFrame.payload(plain) { _, _ in Self.json } }
        }
    }
}
