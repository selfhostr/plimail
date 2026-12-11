import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The "Jours" view, as Calendar draws its days: three days side by side on the hour grid, the hours down the
/// left, the all-day events in a row at the top, the timed ones as cards at their hour (side by side where they
/// overlap) and a red line at the current time. A horizontal swipe slides the days along, one day or a few with
/// a flick; a tap on a card opens the event, a tap on an empty slot starts a new event at that time.
struct AgendaDayGrid: View {
    let events: [CalendarEvent]
    /// The first of the days on screen.
    @Binding var firstDay: Date
    /// Bumped by "Aujourd'hui": brings the current hour back into view.
    let scrollRequest: Int
    let canCreate: Bool
    let tint: (CalendarEvent) -> EventTint
    let open: (CalendarEvent) -> Void
    let create: (Date) -> Void

    static let visibleDays = 3
    /// Days drawn on each side of the screen, so a swipe slides real days in: also the most a flick moves.
    private static let buffer = 3
    private static let hourHeight: CGFloat = 52
    private static let timeWidth: CGFloat = 50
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
                strip(days, columnWidth: columnWidth, gridWidth: gridWidth) { day in dayHeader(day) }
                    .frame(height: 50)
                allDayRow(days, columnWidth: columnWidth, gridWidth: gridWidth)
                Rectangle().fill(Color.line).frame(height: 1)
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
                        .padding(.top, 10)
                        // Room for the "+" button over 23:00.
                        .padding(.bottom, 80)
                    }
                    .onAppear { scrollToStart(proxy) }
                    .onChange(of: scrollRequest) { scrollToStart(proxy) }
                }
            }
            .contentShape(Rectangle())
            .simultaneousGesture(swipe(columnWidth: columnWidth))
        }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: Text("Jour suivant")) { move(by: 1) }
        .accessibilityAction(named: Text("Jour précédent")) { move(by: -1) }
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

    private func dayHeader(_ day: Date) -> some View {
        let today = calendar.isDateInToday(day)
        let weekend = MonthLayout.weekdayIndex(of: day, calendar: calendar) >= 5
        return VStack(spacing: 2) {
            Text(day.formatted(.dateTime.weekday(.abbreviated)))
                .plimailFont(11, weight: .medium)
                .foregroundStyle(today ? Color.agendaToday : Color.ink2)
            Text(day.formatted(.dateTime.day()))
                .plimailFont(17, weight: .semibold)
                .foregroundStyle(today ? Color.white : weekend ? Color.ink2 : Color.ink)
                .frame(width: 30, height: 30)
                .background(today ? Color.agendaToday : Color.clear, in: Circle())
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(day.formatted(.dateTime.weekday(.wide).day().month(.wide)))
        .accessibilityAddTraits(.isHeader)
    }

    // MARK: All day

    /// Up to two pills a day, then "+n"; no row at all when none of the days drawn has an all-day event.
    @ViewBuilder
    private func allDayRow(_ days: [Date], columnWidth: CGFloat, gridWidth: CGFloat) -> some View {
        let perDay = Dictionary(uniqueKeysWithValues: days.map { ($0, DayLayout.allDay(events, on: $0, calendar: calendar)) })
        let most = perDay.values.map(\.count).max() ?? 0
        if most > 0 {
            let shown = min(most, 2)
            let height = CGFloat(shown) * 22 + (most > 2 ? 16 : 0) + 6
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
                    .padding(.horizontal, 2)
                    .frame(maxHeight: .infinity, alignment: .top)
                }
                Text("journée")
                    .plimailFont(10)
                    .foregroundStyle(Color.ink3)
                    .frame(width: Self.timeWidth - 6, alignment: .trailing)
                    .padding(.top, 4)
            }
            .padding(.vertical, 3)
            .frame(height: height)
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
    /// slid to the left; the time now in red when today is on screen.
    private var hourLabels: some View {
        ZStack(alignment: .topTrailing) {
            Color.canvas
            ForEach(0..<24, id: \.self) { hour in
                Text(hourLabel(hour))
                    .plimailFont(11, digits: true)
                    .foregroundStyle(Color.ink3)
                    .padding(.trailing, 6)
                    .offset(y: CGFloat(hour) * Self.hourHeight - 7)
            }
            if todayOnScreen {
                TimelineView(.everyMinute) { context in
                    Text(agendaClock(context.date, calendar: calendar, format: timeFormat))
                        .plimailFont(11, weight: .semibold, digits: true)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .foregroundStyle(Color.agendaToday)
                        .padding(.vertical, 1)
                        .padding(.trailing, 6)
                        .frame(width: Self.timeWidth, alignment: .trailing)
                        .background(Color.canvas)
                        .offset(y: y(ofMinute: minuteOfDay(context.date)) - 8)
                }
            }
        }
        .frame(width: Self.timeWidth, height: Self.hourHeight * 24, alignment: .topTrailing)
        .accessibilityHidden(true)
    }

    /// An hour of a fixed day in UTC, in the user's clock: the hour a change of time skips keeps its label.
    private func hourLabel(_ hour: Int) -> String {
        timeFormat.hour(Date(timeIntervalSince1970: Double(hour) * 3600), timeZone: TimeZone(secondsFromGMT: 0)!)
    }

    // MARK: A day

    private func column(_ day: Date, width: CGFloat) -> some View {
        let blocks = DayLayout.blocks(events, on: day, minimumMinutes: Self.minimumMinutes, calendar: calendar)
        let today = calendar.isDateInToday(day)
        return ZStack(alignment: .topLeading) {
            Color.clear
                .contentShape(Rectangle())
                .onTapGesture(coordinateSpace: .local) { location in tapped(day, at: location.y) }
                .accessibilityHidden(true)
            ForEach(blocks) { block in card(block, width: width) }
            if today {
                TimelineView(.everyMinute) { context in
                    HStack(spacing: 0) {
                        Circle().fill(Color.agendaToday).frame(width: 7, height: 7)
                        Rectangle().fill(Color.agendaToday).frame(height: 1.5)
                    }
                    .offset(x: -3.5, y: y(ofMinute: minuteOfDay(context.date)) - 3.5)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
        }
        .frame(width: width, height: Self.hourHeight * 24, alignment: .topLeading)
        .overlay(alignment: .leading) {
            Rectangle().fill(Color.line).frame(width: 0.5).accessibilityHidden(true)
        }
    }

    private func card(_ block: DayLayout.Block, width: CGFloat) -> some View {
        let event = block.event
        let tint = tint(event)
        let slot = width / CGFloat(max(block.columns, 1))
        let minutes = max(block.endMinute - block.startMinute, Self.minimumMinutes)
        let height = CGFloat(minutes) / 60 * Self.hourHeight
        return VStack(alignment: .leading, spacing: 0) {
            Text(agendaTitle(event))
                .plimailFont(12, weight: .semibold)
                .foregroundStyle(tint.ink)
                .lineLimit(height >= 44 ? 3 : 1)
            if height >= 34 {
                Text(agendaClock(event.start, calendar: calendar, format: timeFormat))
                    .plimailFont(11, digits: true)
                    .foregroundStyle(tint.ink.opacity(0.85))
                    .lineLimit(1)
            }
        }
        .padding(.leading, 7)
        .padding(.trailing, 3)
        .padding(.vertical, 2)
        .frame(width: max(slot - 2, 1), height: max(height - 1, 1), alignment: .topLeading)
        .background(tint.fill)
        .overlay(alignment: .leading) { Rectangle().fill(tint.solid).frame(width: 3) }
        .overlay {
            // An invitation not answered yet: a dashed edge, as Calendar does.
            if event.awaitsAnswer {
                RoundedRectangle(cornerRadius: 5).strokeBorder(tint.solid, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 5))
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
                // Where the flick would have stopped, to the nearest day.
                let days = Int((-drag.predictedEndTranslation.width / columnWidth).rounded())
                settle(by: min(max(days, -Self.buffer), Self.buffer), columnWidth: columnWidth)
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
