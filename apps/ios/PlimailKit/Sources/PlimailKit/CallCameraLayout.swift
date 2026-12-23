import Foundation

/// Which camera pictures the call screen shows large, and how they are arranged. Pure: the screen only draws it.
///
/// - No camera: nothing.
/// - A shared screen on show: the screen has the main place and the cameras go in one horizontal strip of small tiles.
/// - One camera: the full width, with its own shape (16:9, down to 3:4 for a portrait picture).
/// - Two: side by side when both are portrait, stacked otherwise.
/// - Three or more: a grid of two columns.
///
/// Everyone stays in the list of people below (volume, manager actions): a filmed person is a tile here and an avatar there.
public struct CallCameraLayout: Equatable, Sendable {
    public enum Arrangement: Equatable, Sendable {
        case none
        case single
        case stacked
        case sideBySide
        case grid
        /// One horizontal strip of small tiles, under a shared screen.
        case strip
    }

    public struct Tile: Equatable, Sendable, Identifiable {
        public var identity: String
        public var name: String
        public var isLocal: Bool
        public var isMuted: Bool
        public var isSpeaking: Bool
        /// Their sound is off (the peers must come from `RoomCallState.shownPeers`): crossed-out headphones, not a microphone.
        public var isDeafened = false
        /// Width over height, kept between `portrait` and `landscape`.
        public var aspect: Double
        public var id: String { identity }
        public var voiceMark: VoiceMark { VoiceMark(muted: isMuted, deafened: isDeafened) }
    }

    public var arrangement: Arrangement
    public var tiles: [Tile]

    /// 3:4, the most upright a tile gets.
    public static let portrait = 3.0 / 4.0
    /// 16:9, the widest.
    public static let landscape = 16.0 / 9.0
    /// Where a picture counts as upright (both portrait: side by side).
    static let uprightBelow = 1.0
    /// Columns of the grid.
    public static let columns = 2

    /// The tiles for the people of the call. `screenShown`: a shared screen is on show (someone shares and it is not
    /// full screen elsewhere): the cameras then go to the strip.
    public static func make(peers: [CallPeer], screenShown: Bool) -> CallCameraLayout {
        let tiles = peers.filter(\.hasCamera).map {
            Tile(
                identity: $0.identity, name: $0.name, isLocal: $0.isLocal, isMuted: $0.isMuted, isSpeaking: $0.isSpeaking,
                isDeafened: $0.isDeafened, aspect: clamp($0.cameraAspect))
        }
        guard !tiles.isEmpty else { return CallCameraLayout(arrangement: .none, tiles: []) }
        if screenShown { return CallCameraLayout(arrangement: .strip, tiles: tiles) }
        switch tiles.count {
        case 1:
            return CallCameraLayout(arrangement: .single, tiles: tiles)
        case 2:
            let bothUpright = tiles.allSatisfy { $0.aspect < uprightBelow }
            return CallCameraLayout(arrangement: bothUpright ? .sideBySide : .stacked, tiles: tiles)
        default:
            return CallCameraLayout(arrangement: .grid, tiles: tiles)
        }
    }

    /// A picture's shape kept in range; an unknown one (zero, not a number) is 16:9.
    public static func clamp(_ aspect: Double) -> Double {
        guard aspect.isFinite, aspect > 0 else { return landscape }
        return min(landscape, max(portrait, aspect))
    }

    /// The camera shown full screen, or nil: it closes by itself when that person's camera goes off or they leave.
    public static func fullScreen(_ identity: String?, peers: [CallPeer]) -> String? {
        guard let identity, peers.contains(where: { $0.identity == identity && $0.hasCamera }) else { return nil }
        return identity
    }

    /// Whether a camera tile can be shown at all, and which: the tile of `identity`, if it films.
    public func tile(_ identity: String) -> Tile? { tiles.first { $0.identity == identity } }
}
