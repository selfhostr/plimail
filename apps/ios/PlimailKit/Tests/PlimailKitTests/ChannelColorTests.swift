import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChannelColorTests {
    /// The same values as in `packages/tokens/src/avatarColors.test.ts` and on Android.
    @Test func theColourOfAChannelIsTheSameOnEveryClient() {
        #expect(ChannelColor.index(of: "00000000-0000-4000-8000-000000000001") == 2)
        #expect(ChannelColor.index(of: "11111111-2222-4333-8444-555555555555") == 6)
        #expect(ChannelColor.index(of: "ABCDEF00-1234-4ABC-9DEF-0123456789AB") == 4)
        #expect(ChannelColor.index(of: "abcdef00-1234-4abc-9def-0123456789ab") == 4)
        #expect(ChannelColor.hex(of: "00000000-0000-4000-8000-000000000001") == "#8d3f8d")
    }

    @Test func thePaletteIsTheOneOfTheWeb() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()  // PlimailKit
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()  // repo root
            .appendingPathComponent("packages/tokens/src/avatarColors.ts")
        let source = try String(contentsOf: file, encoding: .utf8)
        let start = try #require(source.range(of: "export const avatarColors"))
        let block = source[start.upperBound...].prefix { $0 != "]" }
        #expect(block.matches(of: /#[0-9a-f]{6}/).map { String($0.output) } == AvatarPalette.colors)
    }
}
