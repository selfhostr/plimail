import PlimailKit
import SwiftUI
import UIKit

// The tokens of packages/tokens (through PlimailKit.ColorToken), dark or light with the system, and the few
// shared pieces of the mockups in docs/design/mobile.

extension Color {
    static func token(_ token: ColorToken) -> Color {
        Color(uiColor: UIColor.token(token))
    }

    static let canvas = token(.canvas)
    static let canvasDeep = token(.canvasDeep)
    static let surface = token(.surface)
    static let surfaceRaised = token(.surfaceRaised)
    static let surface2 = token(.surface2)
    static let line = token(.line)
    static let lineStrong = token(.lineStrong)
    static let selected = token(.selected)
    static let ink = token(.ink)
    static let inkBody = token(.inkBody)
    static let inkSoft = token(.inkSoft)
    static let ink2 = token(.ink2)
    static let ink3 = token(.ink3)
    static let primaryFill = token(.primary)
    static let onPrimary = token(.onPrimary)
    static let warning = token(.warning)
    static let warningInk = token(.warningInk)
    static let info = token(.info)
    static let advisory = token(.advisory)
    static let connector = token(.connector)

    /// The ink on an account's colour chip: dark in both themes, the chips being light colours.
    static let onAccent = Color(uiColor: UIColor(hex: ColorToken.onPrimary.dark))

    /// `#rrggbb`, as accounts store their colour.
    init?(accountHex hex: String) {
        guard UIColor.isHex(hex) else { return nil }
        self.init(uiColor: UIColor(hex: hex))
    }
}

extension UIColor {
    /// The token, dark or light with the trait collection.
    static func token(_ token: ColorToken) -> UIColor {
        let dark = UIColor(hex: token.dark)
        let light = UIColor(hex: token.light)
        return UIColor { $0.userInterfaceStyle == .dark ? dark : light }
    }

    static func isHex(_ text: String) -> Bool {
        let digits = text.hasPrefix("#") ? text.dropFirst() : Substring(text)
        return digits.count == 6 && UInt32(digits, radix: 16) != nil
    }

    convenience init(hex: String) {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        let value = UInt32(digits, radix: 16) ?? 0
        self.init(
            red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }
}

/// The filled button of the mockups (ink ground).
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .semibold))
            .frame(maxWidth: .infinity, minHeight: 52)
            .foregroundStyle(Color.onPrimary)
            .background(Color.primaryFill, in: RoundedRectangle(cornerRadius: 14))
            .opacity(isEnabled ? (configuration.isPressed ? 0.85 : 1) : 0.4)
    }
}

/// The outlined button of the mockups.
struct SecondaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .medium))
            .frame(maxWidth: .infinity, minHeight: 52)
            .foregroundStyle(Color.ink)
            .background(configuration.isPressed ? Color.surface2 : .clear, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.lineStrong, lineWidth: 1))
    }
}

/// A labelled input: the label above, the field in a rounded box.
struct FieldBox<Field: View>: View {
    let label: LocalizedStringKey
    @ViewBuilder let field: Field

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label).font(.system(size: 13)).foregroundStyle(Color.ink2)
            field
                .font(.system(size: 16))
                .foregroundStyle(Color.ink)
                .padding(.horizontal, 14)
                .frame(height: 50)
                .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.lineStrong, lineWidth: 1))
        }
    }
}

/// The Plimail mark: an envelope with its corner folded.
struct PlimailMark: View {
    var body: some View {
        Canvas { context, size in
            let s = size.width / 64
            var outline = Path()
            outline.addRect(CGRect(x: 10 * s, y: 18 * s, width: 44 * s, height: 28 * s))
            outline.move(to: CGPoint(x: 10 * s, y: 18 * s))
            outline.addLine(to: CGPoint(x: 32 * s, y: 34 * s))
            outline.addLine(to: CGPoint(x: 54 * s, y: 18 * s))
            var corner = Path()
            corner.move(to: CGPoint(x: 42 * s, y: 46 * s))
            corner.addLine(to: CGPoint(x: 54 * s, y: 34 * s))
            corner.addLine(to: CGPoint(x: 54 * s, y: 46 * s))
            corner.closeSubpath()
            let style = StrokeStyle(lineWidth: 2.4 * s, lineJoin: .round)
            context.stroke(outline, with: .color(.ink), style: style)
            context.fill(corner, with: .color(.ink))
            context.stroke(corner, with: .color(.ink), style: style)
        }
        .frame(width: 64, height: 64)
        .accessibilityHidden(true)
    }
}

/// The model's error, in the warning ink.
struct ErrorText: View {
    let message: String?

    var body: some View {
        if let message {
            Text(message)
                .font(.system(size: 14))
                .foregroundStyle(Color.warningInk)
                .accessibilityIdentifier("errorMessage")
        }
    }
}
