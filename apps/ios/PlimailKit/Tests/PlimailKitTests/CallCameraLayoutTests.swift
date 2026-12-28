import Foundation
import Testing

@testable import PlimailKit

@Suite struct CallCameraLayoutTests {
    private func peer(_ id: String, camera: Bool = true, aspect: Double = 16.0 / 9.0, local: Bool = false, muted: Bool = false)
        -> CallPeer
    {
        CallPeer(identity: id, name: id.uppercased(), isLocal: local, isMuted: muted, hasCamera: camera, cameraAspect: aspect)
    }

    @Test func noCameraMeansNoTile() {
        let layout = CallCameraLayout.make(peers: [peer("a", camera: false), peer("b", camera: false)], screenShown: false)
        #expect(layout.arrangement == .none && layout.tiles.isEmpty)
        // Even with a shared screen.
        #expect(CallCameraLayout.make(peers: [peer("a", camera: false)], screenShown: true).arrangement == .none)
        #expect(CallCameraLayout.make(peers: [], screenShown: false).arrangement == .none)
    }

    @Test func oneCameraTakesTheFullWidthWithItsOwnShape() {
        let wide = CallCameraLayout.make(peers: [peer("a"), peer("b", camera: false)], screenShown: false)
        #expect(wide.arrangement == .single && wide.tiles.map(\.identity) == ["a"])
        #expect(abs(wide.tiles[0].aspect - 16.0 / 9.0) < 0.0001)
        let upright = CallCameraLayout.make(peers: [peer("a", aspect: 9.0 / 16.0)], screenShown: false)
        #expect(upright.tiles[0].aspect == CallCameraLayout.portrait)
        let square = CallCameraLayout.make(peers: [peer("a", aspect: 1)], screenShown: false)
        #expect(square.tiles[0].aspect == 1)
    }

    @Test func twoCamerasAreStackedUnlessBothAreUpright() {
        let wide = CallCameraLayout.make(peers: [peer("a"), peer("b")], screenShown: false)
        #expect(wide.arrangement == .stacked)
        let mixed = CallCameraLayout.make(peers: [peer("a", aspect: 0.75), peer("b")], screenShown: false)
        #expect(mixed.arrangement == .stacked)
        let upright = CallCameraLayout.make(peers: [peer("a", aspect: 0.75), peer("b", aspect: 0.6)], screenShown: false)
        #expect(upright.arrangement == .sideBySide)
    }

    @Test func threeOrMoreGoInAGridInTheOrderOfThePeople() {
        let layout = CallCameraLayout.make(
            peers: [peer("me", local: true), peer("b"), peer("c", camera: false), peer("d"), peer("e")], screenShown: false)
        #expect(layout.arrangement == .grid && layout.tiles.map(\.identity) == ["me", "b", "d", "e"])
        #expect(CallCameraLayout.columns == 2)
    }

    @Test func aSharedScreenHasTheMainPlaceAndTheCamerasGoInAStrip() {
        let one = CallCameraLayout.make(peers: [peer("a")], screenShown: true)
        #expect(one.arrangement == .strip)
        let many = CallCameraLayout.make(peers: [peer("a"), peer("b"), peer("c")], screenShown: true)
        #expect(many.arrangement == .strip && many.tiles.count == 3)
    }

    @Test func aTileKeepsTheNameTheMutedIconAndTheLocalFlag() {
        let layout = CallCameraLayout.make(peers: [peer("me", local: true, muted: true)], screenShown: false)
        let tile = layout.tiles[0]
        #expect(tile.name == "ME" && tile.isMuted && tile.isLocal)
        #expect(layout.tile("me") == tile && layout.tile("x") == nil)
    }

    @Test func anUnknownOrWildShapeIsKeptInRange() {
        #expect(CallCameraLayout.clamp(0) == CallCameraLayout.landscape)
        #expect(CallCameraLayout.clamp(.nan) == CallCameraLayout.landscape)
        #expect(CallCameraLayout.clamp(-3) == CallCameraLayout.landscape)
        #expect(CallCameraLayout.clamp(5) == CallCameraLayout.landscape)
        #expect(CallCameraLayout.clamp(0.1) == CallCameraLayout.portrait)
        #expect(CallCameraLayout.clamp(4.0 / 3.0) == 4.0 / 3.0)
    }

    @Test func theFullScreenClosesByItselfWhenThatCameraGoesOff() {
        let on = [peer("a"), peer("b")]
        #expect(CallCameraLayout.fullScreen("a", peers: on) == "a")
        #expect(CallCameraLayout.fullScreen(nil, peers: on) == nil)
        #expect(CallCameraLayout.fullScreen("a", peers: [peer("a", camera: false), peer("b")]) == nil)
        // The person left.
        #expect(CallCameraLayout.fullScreen("a", peers: [peer("b")]) == nil)
        // Another person's camera going off does not close it.
        #expect(CallCameraLayout.fullScreen("a", peers: [peer("a"), peer("b", camera: false)]) == "a")
    }
}
