/// The colours of `packages/tokens/src/tokens.ts` (`color` and `colorLight`), the same for the web and the
/// apps. `TokensTests` fails when the two files differ: change them together.
public enum ColorToken: String, CaseIterable, Sendable {
    case canvas, canvasDeep, rail, surface, surfaceRaised, surface2, line, lineStrong, selected, selectedLine
    case connector, ink, inkBright, inkBody, inkSoft, ink2, ink3, primary, onPrimary
    case signal, advisory, warning, warningInk, info, switchOff, switchKnob

    /// `#rrggbb` of the dark theme, the one the mockups draw.
    public var dark: String {
        switch self {
        case .canvas: "#07080a"
        case .canvasDeep: "#050607"
        case .rail: "#0d1014"
        case .surface: "#0b0d10"
        case .surfaceRaised: "#0d0f12"
        case .surface2: "#111419"
        case .line: "#16191e"
        case .lineStrong: "#23272e"
        case .selected: "#1d2128"
        case .selectedLine: "#2c3340"
        case .connector: "#4b5563"
        case .ink: "#eceef1"
        case .inkBright: "#ffffff"
        case .inkBody: "#d4d7dc"
        case .inkSoft: "#c9cdd3"
        case .ink2: "#8a919c"
        case .ink3: "#7a818c"
        case .primary: "#eceef1"
        case .onPrimary: "#07080a"
        case .signal: "#2fd17c"
        case .advisory: "#f2b033"
        case .warning: "#ff5c5c"
        case .warningInk: "#ff8a8a"
        case .info: "#7da9ff"
        case .switchOff: "#2b3038"
        case .switchKnob: "#ffffff"
        }
    }

    /// `#rrggbb` of the light theme.
    public var light: String {
        switch self {
        case .canvas: "#fcfcfc"
        case .canvasDeep: "#f7f7f7"
        case .rail: "#f1f1f1"
        case .surface: "#f6f6f6"
        case .surfaceRaised: "#ffffff"
        case .surface2: "#efefef"
        case .line: "#e6e6e6"
        case .lineStrong: "#d2d2d2"
        case .selected: "#e8e8e8"
        case .selectedLine: "#c8c8c8"
        case .connector: "#a3a3a3"
        case .ink: "#0a0a0a"
        case .inkBright: "#000000"
        case .inkBody: "#262626"
        case .inkSoft: "#333333"
        case .ink2: "#525252"
        case .ink3: "#666666"
        case .primary: "#0a0a0a"
        case .onPrimary: "#fcfcfc"
        case .signal: "#0c7a41"
        case .advisory: "#8f5a00"
        case .warning: "#d12a2a"
        case .warningInk: "#b01f1f"
        case .info: "#1f5fc4"
        case .switchOff: "#8f8f8f"
        case .switchKnob: "#ffffff"
        }
    }
}
