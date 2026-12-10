import PlimailKit
import SwiftUI
import UIKit

// What the month and the day views share, drawn like Calendar on the iPhone: an event is a card washed with its
// calendar's colour, its text in that colour (brighter in the dark, deeper in the light), and today is a red disc.

/// The colours of an event's card.
struct EventTint {
    /// The wash behind the text.
    let fill: Color
    /// The title and the time.
    let ink: Color
    /// The calendar's colour itself: the bar at the edge of a block, the dot of an all-day pill.
    let solid: Color

    init(hex: String?) {
        let fallback = UIColor.token(.info)
        let base = hex.flatMap { UIColor.isHex($0) ? UIColor(hex: $0) : nil } ?? fallback
        fill = Color(
            uiColor: UIColor { traits in
                base.resolvedColor(with: traits).withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.3 : 0.18)
            })
        ink = Color(
            uiColor: UIColor { traits in
                base.resolvedColor(with: traits).scaledBrightness(traits.userInterfaceStyle == .dark ? 1.2 : 0.6)
            })
        solid = Color(uiColor: base)
    }
}

extension Color {
    /// Today's day number sits on it, as in Calendar.
    static let agendaToday = Color(uiColor: .systemRed)
}

extension UIColor {
    /// The same hue with its brightness multiplied (kept within 0...1); a colour without HSB is left as it is.
    fileprivate func scaledBrightness(_ factor: CGFloat) -> UIColor {
        var hue: CGFloat = 0
        var saturation: CGFloat = 0
        var brightness: CGFloat = 0
        var alpha: CGFloat = 0
        guard getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: &alpha) else { return self }
        return UIColor(hue: hue, saturation: saturation, brightness: min(max(brightness * factor, 0), 1), alpha: alpha)
    }
}

/// "09:30", the start of a timed event on a card.
func agendaClock(_ date: Date, calendar: Calendar = .current) -> String {
    let c = calendar.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
}

/// An all-day event in one line: a dot of its colour and its title.
struct AllDayPill: View {
    let event: CalendarEvent
    let tint: EventTint
    var size: CGFloat = 11

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "sun.max.fill")
                .plimailFont(size - 2)
                .foregroundStyle(tint.solid)
            Text(agendaTitle(event))
                .plimailFont(size, weight: .semibold)
                .foregroundStyle(tint.ink)
                .lineLimit(1)
        }
        .padding(.horizontal, 5)
        .frame(maxWidth: .infinity, minHeight: size + 9, alignment: .leading)
        .background(tint.fill, in: Capsule())
        .clipShape(Capsule())
    }
}

/// The title, or "(sans titre)".
func agendaTitle(_ event: CalendarEvent) -> String {
    event.summary.isEmpty ? String(localized: "(sans titre)") : event.summary
}
