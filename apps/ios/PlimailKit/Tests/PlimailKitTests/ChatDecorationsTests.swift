import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatDecorationsTests {
    private let directory = DecorationDirectory.parse(
        Data(
            #"""
            {"version":"v7","entries":[
              {"userId":"u1","address":"Alice@Example.COM ","decoration":"or"},
              {"userId":"u2","address":null,"decoration":"ocean"},
              {"userId":"u3","address":"bob@example.com","decoration":"nope"},
              {"userId":"u4","decoration":"cyber"},
              {"address":"x@y.z","decoration":"or"}
            ]}
            """#.utf8))

    @Test func theFifteenAreKnownAndOthersAreNot() {
        #expect(ChatDecorations.ids.count == 15 && Set(ChatDecorations.ids).count == 15)
        #expect(ChatDecorations.isKnown("mythique") && !ChatDecorations.isKnown("nope") && !ChatDecorations.isKnown(""))
    }

    @Test func aMemberAndAnAddressFindTheirDecoration() {
        #expect(directory.id(userId: "u1") == "or" && directory.id(userId: "u2") == "ocean")
        #expect(directory.id(userId: nil, address: " alice@example.com") == "or")
        #expect(directory.id(userId: nil, address: "ALICE@EXAMPLE.COM") == "or")
        #expect(directory.id(userId: "u4") == "cyber")
    }

    @Test func unknownIdsMissingFieldsAndStrangersShowNothing() {
        #expect(directory.id(userId: "u3") == nil && directory.id(userId: nil, address: "bob@example.com") == nil)
        #expect(directory.id(userId: "nobody") == nil && directory.id(userId: nil, address: nil) == nil)
        #expect(directory.id(userId: nil, address: "  ") == nil)
        // A member id wins over an address: an unknown member is not looked up by address.
        #expect(directory.id(userId: "nobody", address: "alice@example.com") == nil)
    }

    @Test func anUnreadableAnswerIsTheEmptyDirectory() {
        for text in ["", "[]", "{}", "not json", #"{"version":"","entries":[]}"#, #"{"entries":[{"userId":"a","decoration":"or"}]}"#,
            #"{"version":3,"entries":[]}"#]
        {
            let parsed = DecorationDirectory.parse(Data(text.utf8))
            #expect(parsed == .empty && parsed.id(userId: "a") == nil)
        }
        let odd = DecorationDirectory.parse(Data(#"{"version":"1","entries":[1,"x",{"userId":5,"decoration":"or"},{"userId":"a","decoration":"or"}]}"#.utf8))
        #expect(odd.id(userId: "a") == "or")
    }

    @Test func withoutAVersionNothingIsDrawn() {
        let none = DecorationDirectory(version: nil, entries: [.init(userId: "a", decoration: "or")])
        #expect(none.id(userId: "a") == nil)
    }

    @Test func theImagePathCarriesTheVersionAndTheSize() {
        #expect(ChatDecorations.imagePath(id: "or", big: false, version: "v7") == "/api/chat/decorations/images/or-small.webp?v=v7")
        #expect(ChatDecorations.imagePath(id: "or", big: true, version: "a b&c") == "/api/chat/decorations/images/or.webp?v=a%20b%26c")
        #expect(ChatDecorations.imagePath(id: "../x", big: true, version: "v") == nil)
        #expect(ChatDecorations.imagePath(id: "or-small", big: true, version: "v") == nil)
    }

    @Test func proportionsFollowTheWeb() {
        // 44 pt: 44 * 0.75 / 0.41 = 80.5, so the small image; the ocean ring has a smaller hole, so a larger image.
        #expect(abs(ChatDecorations.side(avatarSize: 44, id: "or") - 80.49) < 0.01)
        #expect(abs(ChatDecorations.side(avatarSize: 44, id: "ocean") - 106.45) < 0.01)
        #expect(ChatDecorations.usesBigImage(avatarSize: 44) == true)
        #expect(ChatDecorations.usesBigImage(avatarSize: 32) == false)
        #expect(ChatDecorations.usesBigImage(avatarSize: 34.9) == false && ChatDecorations.usesBigImage(avatarSize: 35) == true)
        #expect(ChatDecorations.hole(of: "cuivre") == 0.43 && ChatDecorations.hole(of: "or") == 0.41)
    }

    @Test func smallAvatarsAreLeftAlone() {
        #expect(!ChatDecorations.shows(avatarSize: 20) && !ChatDecorations.shows(avatarSize: 23.9))
        #expect(ChatDecorations.shows(avatarSize: 24) && ChatDecorations.shows(avatarSize: 96))
    }

    @Test func theStatusDotMovesOntoThePhotoCorner() {
        #expect(ChatDecorations.dotInset(avatarSize: 44) == 3.5)
        #expect(ChatDecorations.dotInset(avatarSize: 24) == 1)
        #expect(ChatDecorations.dotInset(avatarSize: 8) == 0)
    }

    @Test func onlyAnAuthenticatedMailOutsideJunkShowsADecoration() {
        #expect(ChatDecorations.mailAddress("a@b.c", junk: false, authenticated: true) == "a@b.c")
        // Junk folder.
        #expect(ChatDecorations.mailAddress("a@b.c", junk: true, authenticated: true) == nil)
        // Failed authentication.
        #expect(ChatDecorations.mailAddress("a@b.c", junk: false, authenticated: false) == nil)
        // Missing authentication information: nothing, never a guess.
        #expect(ChatDecorations.mailAddress("a@b.c", junk: false, authenticated: nil) == nil)
        #expect(ChatDecorations.mailAddress("a@b.c", junk: true, authenticated: nil) == nil)
        #expect(ChatDecorations.mailAddress(nil, junk: false, authenticated: true) == nil)
        #expect(ChatDecorations.mailAddress(" ", junk: false, authenticated: true) == nil)
    }

    @Test func theFeatureFlagIsAnObjectNotNull() throws {
        func features(_ json: String) throws -> ChatFeatures { try ChatCoding.decoder().decode(ChatFeatures.self, from: Data(json.utf8)) }
        #expect(try features(#"{"decorations":{"version":"v","available":["or"]}}"#).decorations)
        #expect(try !features(#"{"decorations":null}"#).decorations)
        #expect(try !features(#"{}"#).decorations)
        let again = try ChatCoding.decoder().decode(ChatFeatures.self, from: JSONEncoder().encode(ChatFeatures(decorations: true)))
        #expect(again.decorations)
    }
}

@Suite struct DecorationPickerTests {
    private func directory(_ entries: [DecorationDirectory.Entry], taken: [String]? = nil) -> DecorationDirectory {
        DecorationDirectory(version: "v1", entries: entries, taken: taken)
    }

    @Test func cellsMarkMineTakenAndFree() {
        let dir = directory(
            [.init(userId: "me", decoration: "or"), .init(userId: "u2", decoration: "argent")], taken: ["or", "argent", "cyber"])
        let cells = DecorationPicker.cells(
            available: ["cuivre", "argent", "or", "cyber", "nope", "or"], mine: "or", directory: dir, userId: "me")
        #expect(cells.map(\.id) == ["cuivre", "argent", "or", "cyber"])
        #expect(cells[0].state == .free)
        #expect(cells[1].state == .taken(by: "u2"))
        #expect(cells[2].state == .mine)
        #expect(cells[3].state == .taken(by: nil))  // worn by somebody the caller does not know of
        #expect(cells.map(\.isChoosable) == [true, false, false, false])
    }

    @Test func anOlderDirectoryHasNoTakenList() {
        let dir = directory([.init(userId: "u2", decoration: "argent")])
        #expect(dir.taken == ["argent"])
        let none = DecorationDirectory.parse(Data(#"{"version":"v","entries":[{"userId":"u2","decoration":"or"}],"taken":["or","emeraude","bad"]}"#.utf8))
        #expect(none.taken == ["or", "emeraude"])
        #expect(none.wearer(of: "or", excluding: "me") == "u2")
        #expect(none.wearer(of: "or", excluding: "u2") == nil)
        #expect(none.wearer(of: "emeraude", excluding: nil) == nil)
    }

    @Test func anAcceptedChoiceIsAppliedAtOnce() {
        var dir = directory(
            [.init(userId: "me", address: "Me@x.ch", decoration: "or"), .init(userId: "u2", address: "u2@x.ch", decoration: "argent")],
            taken: ["or", "argent", "cyber"])
        dir.wear("cuivre", userId: "me")
        #expect(dir.byUser == ["me": "cuivre", "u2": "argent"])
        #expect(dir.byAddress == ["me@x.ch": "cuivre", "u2@x.ch": "argent"])
        #expect(dir.taken == ["cuivre", "argent", "cyber"])  // « or » is free again
        dir.wear("cuivre", userId: "me")
        #expect(dir.taken == ["cuivre", "argent", "cyber"])
        dir.wear(nil, userId: "me")
        #expect(dir.byUser == ["u2": "argent"] && dir.byAddress == ["u2@x.ch": "argent"])
        #expect(dir.taken == ["argent", "cyber"])
    }

    @Test func everyImageOfThePickerHasTheSameSide() {
        for id in ChatDecorations.ids {
            let size = ChatDecorations.avatarSize(side: 104, id: id)
            #expect(abs(ChatDecorations.side(avatarSize: size, id: id) - 104) < 0.001)
            #expect(ChatDecorations.usesBigImage(avatarSize: size))
        }
    }

    @Test func outcomes() {
        #expect(DecorationPicker.outcome(of: ChatAPIError(status: 409, code: "decoration_taken", takenBy: "u9")) == .taken(by: "u9"))
        #expect(DecorationPicker.outcome(of: ChatAPIError(status: 409, code: "decoration_taken")) == .taken(by: nil))
        #expect(DecorationPicker.outcome(of: ChatAPIError(status: 404, code: "decorations_unavailable")) == .unavailable)
        #expect(DecorationPicker.outcome(of: ChatAPIError(status: 500, code: nil)) == .failed)
        #expect(DecorationPicker.outcome(of: URLError(.notConnectedToInternet)) == .failed)
    }

    @Test func theServersAnswerIsRead() {
        #expect(DecorationWear.worn(in: Data(#"{"decoration":"or"}"#.utf8)) == "or")
        #expect(DecorationWear.worn(in: Data(#"{"decoration":null}"#.utf8)) == nil)
        #expect(DecorationWear.worn(in: Data(#"{"decoration":"zzz"}"#.utf8)) == nil)
        #expect(DecorationWear.worn(in: Data("x".utf8)) == nil)
    }

    @Test func theChoiceBodyAlwaysCarriesTheKey() throws {
        #expect(String(decoding: try JSONEncoder().encode(DecorationChoice(decoration: nil)), as: UTF8.self) == #"{"decoration":null}"#)
        #expect(String(decoding: try JSONEncoder().encode(DecorationChoice(decoration: "or")), as: UTF8.self) == #"{"decoration":"or"}"#)
    }

    @Test func featuresListTheDecorationsTheServerHas() throws {
        let json = Data(#"{"decorations":{"version":"v","available":["or","nope","argent"]}}"#.utf8)
        let features = try ChatCoding.decoder().decode(ChatFeatures.self, from: json)
        #expect(features.decorations)
        #expect(features.decorationIds == ["or", "argent"])
        let again = try ChatCoding.decoder().decode(ChatFeatures.self, from: JSONEncoder().encode(features))
        #expect(again.decorationIds == ["or", "argent"])
        let none = try ChatCoding.decoder().decode(ChatFeatures.self, from: Data(#"{"decorations":null}"#.utf8))
        #expect(!none.decorations && none.decorationIds.isEmpty)
    }
}
