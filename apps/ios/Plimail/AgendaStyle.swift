import PlimailKit
import PlimailWidgetData
import SwiftUI
import UIKit

// What the month and the day views share, drawn like Calendar on the iPhone: an event is a card washed with its
// calendar's colour, its text in that colour (brighter in the dark, deeper in the light), and today is a white disc.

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
                base.resolvedColor(with: traits).withAlphaComponent(0.22)
            })
        ink = Color.ink
        solid = Color(uiColor: base)
    }
}

extension Color {
    /// Today's day number sits on it: the ink (white in dark), the number in the canvas colour over it.
    static let agendaToday = Color.ink
}

/// "09:30" or "9:30 AM", the start of a timed event on a card, in the user's clock.
func agendaClock(_ date: Date, calendar: Calendar = .current, format: TimeFormat) -> String {
    format.time(date, timeZone: calendar.timeZone)
}

/// An all-day event in one line: a wash of its colour with a 3 pt bar of it on the left.
struct AllDayPill: View {
    let event: CalendarEvent
    let tint: EventTint
    var size: CGFloat = 12

    var body: some View {
        Text(agendaTitle(event))
            .plimailFont(size, weight: .semibold)
            .foregroundStyle(Color.ink)
            .lineLimit(1)
            .padding(.leading, 8)
            .padding(.trailing, 4)
            .frame(maxWidth: .infinity, minHeight: 20, alignment: .leading)
            .background(tint.fill)
            .overlay(alignment: .leading) { Rectangle().fill(tint.solid).frame(width: 3) }
            .clipShape(RoundedRectangle(cornerRadius: 6))
    }
}

/// Mois / Semaine / Jour: a full-width track (32 pt) with the chosen one on a raised capsule.
struct AgendaModePicker: View {
    @Binding var mode: AgendaMode

    private static let modes: [AgendaMode] = [.month, .threeDays, .day]

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Self.modes) { item in
                let chosen = item == mode
                Button {
                    mode = item
                } label: {
                    Text(item.title)
                        .plimailFont(13, weight: chosen ? .semibold : .medium)
                        .foregroundStyle(Color.ink)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(chosen ? Color.agendaSegment : Color.clear, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
            }
        }
        .padding(2)
        .frame(height: 32)
        .background(Color.surface2, in: Capsule())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("agendaModePicker")
    }
}

/// The week of the chosen day, Monday first: the letter over the number, the chosen day on a white disc.
struct AgendaWeekStrip: View {
    @Binding var day: Date
    @Environment(\.calendar) private var calendar

    var body: some View {
        let days = Week.days(around: day, calendar: calendar)
        HStack(spacing: 0) {
            ForEach(Array(days.enumerated()), id: \.element) { index, date in
                let chosen = calendar.isDate(date, inSameDayAs: day)
                Button {
                    day = calendar.startOfDay(for: date)
                } label: {
                    VStack(spacing: 4) {
                        Text(date.formatted(.dateTime.weekday(.narrow)))
                            .plimailFont(12, weight: .medium)
                            .foregroundStyle(Color.ink2)
                        Text(date.formatted(.dateTime.day()))
                            .plimailFont(17, weight: chosen ? .semibold : .regular, digits: true)
                            .foregroundStyle(chosen ? Color.canvas : index >= 5 ? Color.ink2 : Color.ink)
                            .frame(width: 32, height: 32)
                            .background(chosen ? Color.agendaToday : Color.clear, in: Circle())
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(date.formatted(.dateTime.weekday(.wide).day().month(.wide)))
                .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : [.isButton])
                .accessibilityIdentifier("weekDay-\(index)")
            }
        }
    }
}

extension Color {
    /// The chosen segment of the mode picker.
    static let agendaSegment = Color(
        uiColor: UIColor { traits in traits.userInterfaceStyle == .dark ? UIColor(hex: "#3a3d44") : .white })
}

/// The title, or "(sans titre)".
func agendaTitle(_ event: CalendarEvent) -> String {
    event.summary.isEmpty ? String(localized: "(sans titre)") : event.summary
}

extension Color {
    /// The "now" line and its time in the single-day view.
    static let agendaNow = Color.ink
}

/// "09:30" or "9:30 AM" for a minute of the day; its end, 24:00, in the 24-hour clock.
nonisolated func agendaMinuteLabel(_ minute: Int, format: TimeFormat) -> String {
    if minute >= 24 * 60, format.uses24Hour() { return "24:00" }
    // A minute of a fixed day in UTC: one that a change of time skips keeps its label.
    return format.time(Date(timeIntervalSince1970: Double(minute) * 60), timeZone: TimeZone(secondsFromGMT: 0)!)
}

/// An hour on the grid's lines: "08:00" or "8 AM".
nonisolated func agendaHourLabel(_ hour: Int, format: TimeFormat) -> String {
    format.hour(Date(timeIntervalSince1970: Double(hour) * 3600), timeZone: TimeZone(secondsFromGMT: 0)!)
}

/// "3 rendez-vous · libre de 10:30 à 13:30 et dès 16:00": what the day holds and the time it leaves.
nonisolated func agendaDaySummary(count: Int, free: [DayTimeline.FreeRange], format: TimeFormat) -> String {
    let busy =
        count == 0
        ? String(localized: "Aucun rendez-vous")
        : count == 1 ? String(localized: "1 rendez-vous") : String(localized: "\(count) rendez-vous")
    guard !free.isEmpty else { return busy + " · " + String(localized: "journée complète") }
    let parts = free.prefix(3).map { range in
        range.runsToEnd()
            ? String(localized: "dès \(agendaMinuteLabel(range.start, format: format))")
            : String(
                localized:
                    "de \(agendaMinuteLabel(range.start, format: format)) à \(agendaMinuteLabel(range.end, format: format))")
    }
    let wholeWindow = free.count == 1 && free[0].start <= DayTimeline.startHour * 60 && free[0].runsToEnd()
    if wholeWindow { return busy + " · " + String(localized: "libre toute la journée") }
    return busy + " · " + String(localized: "libre") + " " + parts.joined(separator: " " + String(localized: "et") + " ")
}
