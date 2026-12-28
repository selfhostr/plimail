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

    @MainActor private static var known: [String?: EventTint] = [:]

    /// The tint of a colour, made once: a month of chips asks for the same few.
    @MainActor static func cached(hex: String?) -> EventTint {
        if let tint = known[hex] { return tint }
        let tint = EventTint(hex: hex)
        known[hex] = tint
        return tint
    }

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
    /// Saturdays and Sundays, behind a column of the grid, a day of the month, a small month's day: a wash over the
    /// canvas, darker in the light theme and lighter in the dark one. See-through, so the hour lines, the today
    /// tint and the cards over it stay as they are.
    static let agendaWeekend = Color(
        uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(white: 1, alpha: 0.045) : UIColor(white: 0, alpha: 0.04)
        })

    /// Today's day number sits on it: the ink (white in dark), the number in the canvas colour over it.
    static let agendaToday = Color.ink
}

/// One day's column of an hour grid, tinted outside the working hours: the ink of the theme at 5 % before the start
/// and after the end of a weekday, at 12 % all day on Saturday and Sunday, with a thin line at the two limits of
/// the work. Under the events and the lines of the hours, and it takes no tap.
struct WorkingHoursShade: View {
    let day: Date
    let hours: WorkingHours
    let hourHeight: CGFloat

    static let weekdayOpacity = 0.05
    static let weekendOpacity = 0.12

    var body: some View {
        let weekday = Calendar.current.component(.weekday, from: day)
        let weekend = WorkingHours.isWeekend(weekday: weekday)
        ZStack(alignment: .topLeading) {
            ForEach(hours.offHours(weekday: weekday), id: \.lowerBound) { range in
                Color.ink.opacity(weekend ? Self.weekendOpacity : Self.weekdayOpacity)
                    .frame(height: CGFloat(range.count) * hourHeight)
                    .offset(y: CGFloat(range.lowerBound) * hourHeight)
            }
            ForEach(hours.limits(weekday: weekday), id: \.self) { hour in
                Rectangle().fill(Color.ink.opacity(0.3)).frame(height: 1)
                    .offset(y: CGFloat(hour) * hourHeight - 0.5)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .allowsHitTesting(false)
        .modifier(ShadeProbe(kind: weekend ? "weekend" : "weekday", value: weekend ? "weekend" : "\(hours.start)-\(hours.end)"))
    }
}

/// What the UI tests read of a tint: an element with the kind of day and the hours. Only when the app is launched
/// with `-exposeWorkingHours`; for VoiceOver the tint is nothing to read.
private struct ShadeProbe: ViewModifier {
    let kind: String
    let value: String
    private static let exposed = ProcessInfo.processInfo.arguments.contains("-exposeWorkingHours")

    func body(content: Content) -> some View {
        if Self.exposed {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Heures de travail")
                .accessibilityIdentifier("workingHoursShade-\(kind)")
                .accessibilityValue(value)
        } else {
            content.accessibilityHidden(true)
        }
    }
}

/// A day's number, on the today disc when `filled`. The disc has a fixed size and the number sits in its centre: a
/// frame that grew with the text, or padding around it, pulled two-digit numbers to one side.
struct AgendaDayNumber: View {
    let date: Date
    let filled: Bool
    var color = Color.ink
    var weight: Font.Weight = .regular
    @ScaledMetric private var size: CGFloat
    @ScaledMetric private var diameter: CGFloat

    init(date: Date, filled: Bool, size: CGFloat, diameter: CGFloat, color: Color = .ink, weight: Font.Weight = .regular) {
        self.date = date
        self.filled = filled
        self.color = color
        self.weight = weight
        _size = ScaledMetric(wrappedValue: size, relativeTo: .body)
        _diameter = ScaledMetric(wrappedValue: diameter, relativeTo: .body)
    }

    @Environment(\.calendar) private var calendar

    var body: some View {
        Text(String(calendar.component(.day, from: date)))
            .font(.system(size: size, weight: filled ? .semibold : weight).monospacedDigit())
            .foregroundStyle(filled ? Color.canvas : color)
            .lineLimit(1)
            .fixedSize()
            .frame(width: diameter, height: diameter, alignment: .center)
            .background { if filled { Circle().fill(Color.agendaToday) } }
    }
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
                        AgendaDayNumber(
                            date: date, filled: chosen, size: 17, diameter: 35, color: index >= 5 ? Color.ink2 : Color.ink)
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
