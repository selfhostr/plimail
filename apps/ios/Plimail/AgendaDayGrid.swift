import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The "3 jours" view: three days side by side on the hour grid (the week strip above is AgendaView's), the
/// hours down the left, the all-day events in a row at the top, the timed ones as cards at their hour (side by
/// side where they overlap) and a white line at the current time on today's column. A horizontal swipe moves
/// to the three days before or after; a tap on a card opens the event, a tap on an empty slot starts a new
/// event at that time.
struct AgendaDayGrid: View {
    let events: [CalendarEvent]
    /// The first of the three days on screen; a swipe moves it by three days.
    @Binding var firstDay: Date
    /// Bumped by "Aujourd'hui": brings the current hour back into view.
    let scrollRequest: Int
    let canCreate: Bool
    /// Réglages › Agenda: the hours outside them are tinted.
    let workingHours: WorkingHours
    let tint: (CalendarEvent) -> EventTint
    let open: (CalendarEvent) -> Void
    let create: (Date) -> Void

    static let visibleDays = 3
    /// Days drawn on each side of the screen, so a swipe slides real days in: also the most a flick moves.
    private static let buffer = 3
    private static let hourHeight: CGFloat = 48
    static let timeWidth: CGFloat = 52
    /// The shortest card drawn, in minutes of the grid: enough for one line of title.
    private static let minimumMinutes = 22
    /// The hour the grid opens on when today is not on screen.
    private static let morning = 7

    @State private var dragOffset: CGFloat = 0
    @State private var axis: Axis?
    @State private var settling = false

    private var calendar: Calendar { .current }
    @Environment(\.timeFormat) private var timeFormat

    /// The days drawn: the three on screen and `buffer` on each side.
    private var days: [Date] {
        let first = calendar.startOfDay(for: firstDay)
        return (-Self.buffer..<(Self.visibleDays + Self.buffer)).compactMap {
            calendar.date(byAdding: .day, value: $0, to: first)
        }
    }

    private var todayOnScreen: Bool {
        days[Self.buffer..<(Self.buffer + Self.visibleDays)].contains { calendar.isDateInToday($0) }
    }

    var body: some View {
        GeometryReader { geometry in
            let gridWidth = max(geometry.size.width - Self.timeWidth, 1)
            let columnWidth = gridWidth / CGFloat(Self.visibleDays)
            let days = self.days
            VStack(spacing: 0) {
                Rectangle().fill(Color.line).frame(height: 1)
                allDayRow(days, columnWidth: columnWidth, gridWidth: gridWidth)
                ScrollViewReader { proxy in
                    ScrollView(.vertical) {
                        ZStack(alignment: .topLeading) {
                            hourLines
                            hourAnchors
                            strip(days, columnWidth: columnWidth, gridWidth: gridWidth) { day in
                                column(day, width: columnWidth)
                            }
                            .frame(height: Self.hourHeight * 24)
                            hourLabels
                        }
                        .padding(.top, 8)
                        // The day ends at 24:00: only the docked bar's height under it, so the last hour clears the bar and the
                        // scroll stops there.
                        .padding(.bottom, ShellBar.contentHeight + 4)
                    }
                    .onAppear { scrollToStart(proxy) }
                    .reportsScroll()
                    .onChange(of: scrollRequest) { scrollToStart(proxy) }
                }
            }
            .contentShape(Rectangle())
            .simultaneousGesture(swipe(columnWidth: columnWidth))
        }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: Text("3 jours suivants")) { move(by: 3) }
        .accessibilityAction(named: Text("3 jours précédents")) { move(by: -3) }
    }

    // MARK: The strip of days

    /// The days side by side, slid by the swipe and clipped to the grid; the time column stays put on the left.
    private func strip<Content: View>(
        _ days: [Date], columnWidth: CGFloat, gridWidth: CGFloat, @ViewBuilder content: @escaping (Date) -> Content
    ) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(days.enumerated()), id: \.element) { index, day in
                let onScreen = index >= Self.buffer && index < Self.buffer + Self.visibleDays
                content(day)
                    .frame(width: columnWidth)
                    .accessibilityHidden(!onScreen)
            }
        }
        .offset(x: -CGFloat(Self.buffer) * columnWidth + dragOffset)
        .frame(width: gridWidth, alignment: .leading)
        .clipped()
        .contentShape(Rectangle())
        .padding(.leading, Self.timeWidth)
    }

    // MARK: All day

    /// Up to two blocks a day, then "+n"; no row at all when none of the days drawn has an all-day event.
    @ViewBuilder
    private func allDayRow(_ days: [Date], columnWidth: CGFloat, gridWidth: CGFloat) -> some View {
        let perDay = Dictionary(uniqueKeysWithValues: days.map { ($0, DayLayout.allDay(events, on: $0, calendar: calendar)) })
        let most = perDay.values.map(\.count).max() ?? 0
        if most > 0 {
            let shown = min(most, 2)
            let height = CGFloat(shown) * 22 + (most > 2 ? 14 : 0) + 4
            ZStack(alignment: .topLeading) {
                strip(days, columnWidth: columnWidth, gridWidth: gridWidth) { day in
                    let items = perDay[day] ?? []
                    VStack(spacing: 2) {
                        ForEach(items.prefix(2)) { event in
                            AllDayPill(event: event, tint: tint(event))
                                .onTapGesture { open(event) }
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(agendaTitle(event))
                                .accessibilityValue(String(localized: "Toute la journée"))
                                .accessibilityAddTraits(.isButton)
                                .accessibilityAction { open(event) }
                                .accessibilityIdentifier("event-\(event.id)")
                        }
                        if items.count > 2 {
                            Text("+\(items.count - 2)")
                                .plimailFont(11, weight: .medium)
                                .foregroundStyle(Color.ink2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.leading, 4)
                        }
                    }
                    .padding(.horizontal, 1)
                    .frame(maxHeight: .infinity, alignment: .top)
                }
                Text("Jour")
                    .plimailFont(10)
                    .foregroundStyle(Color.ink2)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .frame(width: Self.timeWidth - 6, alignment: .trailing)
                    .padding(.top, 5)
            }
            .padding(.vertical, 2)
            .frame(height: height)
            Rectangle().fill(Color.line).frame(height: 1)
        }
    }

    // MARK: The hours

    private var hourLines: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { _ in
                VStack(spacing: 0) {
                    Rectangle().fill(Color.line).frame(height: 0.5)
                    Spacer(minLength: 0)
                }
                .frame(height: Self.hourHeight)
            }
        }
        .padding(.leading, Self.timeWidth)
        .accessibilityHidden(true)
    }

    /// Where `scrollTo` aims: one invisible row per hour.
    private var hourAnchors: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { hour in
                Color.clear.frame(width: 1, height: Self.hourHeight).id(HourAnchor(hour: hour))
            }
        }
        .accessibilityHidden(true)
    }

    /// "00:00" (or "12 AM") to "23:00" on their lines, over a plain ground that also keeps taps there off the days
    /// slid to the left; the time now in bold when today is on screen, and the hour it would overlap left out.
    private var hourLabels: some View {
        TimelineView(.everyMinute) { context in
            let now = todayOnScreen ? y(ofMinute: minuteOfDay(context.date)) : nil
            ZStack(alignment: .topTrailing) {
                Color.canvas
                ForEach(0..<24, id: \.self) { hour in
                    let top = CGFloat(hour) * Self.hourHeight
                    if now.map({ abs($0 - top) >= 14 }) ?? true {
                        Text(agendaHourLabel(hour, format: timeFormat))
                            .plimailFont(11, digits: true)
                            .monospacedDigit()
                            .lineLimit(1)
                            .fixedSize()
                            .foregroundStyle(Color.ink2)
                            .padding(.trailing, 6)
                            .offset(y: top - 7)
                    }
                }
                if let now {
                    Text(agendaClock(context.date, calendar: calendar, format: timeFormat))
                        .plimailFont(11, weight: .semibold, digits: true)
                        .lineLimit(1)
                        .fixedSize()
                        .foregroundStyle(Color.agendaToday)
                        .padding(.trailing, 6)
                        .offset(y: now - 7)
                }
            }
            .frame(width: Self.timeWidth, height: Self.hourHeight * 24, alignment: .topTrailing)
        }
        .accessibilityHidden(true)
    }

    // MARK: A day

    private func column(_ day: Date, width: CGFloat) -> some View {
        let blocks = DayLayout.blocks(events, on: day, minimumMinutes: Self.minimumMinutes, calendar: calendar)
        let today = calendar.isDateInToday(day)
        return ZStack(alignment: .topLeading) {
            (today ? Color.ink.opacity(0.03) : Color.clear)
                .contentShape(Rectangle())
                .onHold { location in tapped(day, at: location.y) }
                .accessibilityHidden(true)
            WorkingHoursShade(day: day, hours: workingHours, hourHeight: Self.hourHeight)
            ForEach(blocks) { block in card(block, width: width) }
            if today {
                TimelineView(.everyMinute) { context in
                    HStack(spacing: 0) {
                        Circle().fill(Color.agendaToday).frame(width: 8, height: 8)
                        Rectangle().fill(Color.agendaToday).frame(height: 2)
                    }
                    .frame(width: width, alignment: .leading)
                    .offset(x: 0, y: y(ofMinute: minuteOfDay(context.date)) - 4)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
        }
        .frame(width: width, height: Self.hourHeight * 24, alignment: .topLeading)
        .overlay(alignment: .leading) {
            Rectangle().fill(Color.line).frame(width: 1).accessibilityHidden(true)
        }
    }

    private func card(_ block: DayLayout.Block, width: CGFloat) -> some View {
        let event = block.event
        let tint = tint(event)
        let slot = width / CGFloat(max(block.columns, 1))
        let minutes = max(block.endMinute - block.startMinute, Self.minimumMinutes)
        let height = CGFloat(minutes) / 60 * Self.hourHeight
        return VStack(alignment: .leading, spacing: 0) {
            // A long word breaks anywhere in a narrow column rather than being cut off.
            // In a narrow slot one line that ends in "…", not a word broken letter by letter.
            Text(agendaTitle(event))
                .plimailFont(12, weight: .semibold)
                .foregroundStyle(Color.ink)
                .lineLimit(slot < 64 ? 1 : max(Int((height - 6) / 15) - (height >= 44 ? 1 : 0), 1))
                .multilineTextAlignment(.leading)
            if height >= 44 {
                Text(agendaClock(event.start, calendar: calendar, format: timeFormat))
                    .plimailFont(11, digits: true)
                    .foregroundStyle(Color.ink2)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .padding(.leading, 6)
        .padding(.trailing, 2)
        .padding(.vertical, 3)
        .frame(width: max(slot - 2, 1), height: max(height - 1, 1), alignment: .topLeading)
        .background(tint.fill)
        .overlay(alignment: .leading) { Rectangle().fill(tint.solid).frame(width: 3) }
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .overlay {
            // An invitation not answered yet: a dashed edge, as Calendar does.
            if event.awaitsAnswer {
                RoundedRectangle(cornerRadius: 6).strokeBorder(tint.solid, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
            }
        }
        .offset(x: CGFloat(block.column) * slot + 1, y: y(ofMinute: block.startMinute))
        .onTapGesture { open(event) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(agendaTitle(event))
        .accessibilityValue(event.timeLabel(in: calendar, format: timeFormat))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { open(event) }
        .accessibilityIdentifier("event-\(event.id)")
    }

    // MARK: Geometry

    private func y(ofMinute minute: Int) -> CGFloat {
        CGFloat(minute) / 60 * Self.hourHeight
    }

    private func minuteOfDay(_ date: Date) -> Int {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return (c.hour ?? 0) * 60 + (c.minute ?? 0)
    }

    /// A new event at the half hour that was tapped.
    private func tapped(_ day: Date, at y: CGFloat) {
        guard canCreate else { return }
        let minute = min(max(Int(y / Self.hourHeight * 60) / 30 * 30, 0), 23 * 60 + 30)
        guard let start = calendar.date(bySettingHour: minute / 60, minute: minute % 60, second: 0, of: day) else { return }
        create(start)
    }

    /// The hour before now when today is on screen, else the morning.
    private func scrollToStart(_ proxy: ScrollViewProxy) {
        let hour = todayOnScreen ? max(calendar.component(.hour, from: .now) - 1, 0) : Self.morning
        proxy.scrollTo(HourAnchor(hour: min(hour, 16)), anchor: .top)
    }

    // MARK: Swiping

    private func swipe(columnWidth: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12)
            .onChanged { drag in
                if axis == nil {
                    axis = abs(drag.translation.width) > abs(drag.translation.height) ? .horizontal : .vertical
                }
                guard axis == .horizontal, !settling else { return }
                let limit = CGFloat(Self.buffer) * columnWidth
                dragOffset = min(max(drag.translation.width, -limit), limit)
            }
            .onEnded { drag in
                let horizontal = axis == .horizontal
                axis = nil
                guard horizontal, !settling else { return }
                // A third of the grid (one column), or a flick that would carry that far, turns three days.
                let travelled = -drag.predictedEndTranslation.width
                let pages = travelled > columnWidth ? 1 : travelled < -columnWidth ? -1 : 0
                settle(by: pages * Self.visibleDays, columnWidth: columnWidth)
            }
    }

    /// Slides to the day `days` away, then makes it the first day without moving anything on screen.
    private func settle(by days: Int, columnWidth: CGFloat) {
        settling = true
        withAnimation(.snappy(duration: 0.28)) {
            dragOffset = -CGFloat(days) * columnWidth
        } completion: {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                if days != 0, let next = calendar.date(byAdding: .day, value: days, to: firstDay) {
                    firstDay = calendar.startOfDay(for: next)
                }
                dragOffset = 0
            }
            settling = false
        }
    }

    private func move(by days: Int) {
        guard let next = calendar.date(byAdding: .day, value: days, to: firstDay) else { return }
        firstDay = calendar.startOfDay(for: next)
    }
}

/// The id of an hour's row for `scrollTo`, a type of its own so it never matches the hours' `ForEach` ids.
private struct HourAnchor: Hashable {
    let hour: Int
}
