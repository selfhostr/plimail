/// The colours of `packages/tokens/src/avatarColors.ts` (white text on each); `ChannelColorTests` fails when the two
/// lists differ.
public enum AvatarPalette {
    public static let colors = [
        "#7a3f2c", "#2c5f52", "#8d3f8d", "#576d31", "#2b4a7f", "#8a5a1f",
        "#366d78", "#8d3f5c", "#34743f", "#5b3b7a", "#6b6a28", "#55606f",
    ]
}

/// The colour of a channel, computed from its id the same way on the web, the iPhone and Android: FNV-1a on 32 bits over
/// the id in lower case.
public enum ChannelColor {
    /// A constant, not the length of the list: a colour added to the list must not change the colour of the channels.
    static let count: UInt32 = 12

    public static func index(of id: String) -> Int {
        var hash: UInt32 = 0x811c_9dc5
        for byte in id.lowercased().utf8 {
            hash = (hash ^ UInt32(byte)) &* 0x0100_0193
        }
        return Int(hash % count)
    }

    /// `#rrggbb`, the same in the light and the dark theme.
    public static func hex(of id: String) -> String { AvatarPalette.colors[index(of: id)] }
}
