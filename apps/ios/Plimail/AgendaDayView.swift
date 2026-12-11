import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The "Jour" view: one day over the whole width. A week strip to jump between days, a thin bar of the day from
/// 08:00 to 20:00 with what is free, then the hour grid in a single column. A horizontal swipe on the grid goes
/// to the day before or after; a tap on a card opens the event, a tap on an empty slot starts a new one.
struct AgendaDayView: View {
    let events: [CalendarEvent]
    @Binding var day: Date
    /// Bumped by "Aujourd'hui": brings the current hour back into view.
    let scrollRequest: Int
    let canCreate: Bool
    let tint: (CalendarEvent) -> EventTint
    let open: (CalendarEvent) -> Void
    let create: (Date) -> Void
    let refresh: () async -> Void

    private let hourHeight: CGFloat = 60
    private let timeWidth: CGFloat = 56
    private let minimumMinutes = 30
    private let morning = 7

    @State private var dragOffset: CGFloat = 0
    @State private var axis: Axis?
    @State private var settling = false

    private var calendar: Calendar { .current }
    @Environment(\.timeFormat) private var timeFormat

    /// The day before, the day itself and the day after: what a swipe slides in.
    private var pages: [Date] {
        let start = calendar.startOfDay(for: day)
        return (-1...1).compactMap { calendar.date(byAdding: .day, value: $0, to: start) }
    }

    private var isToday: Bool { calendar.isDateInToday(day) }

    var body: some View {
        VStack(spacing: 0) {
            weekStrip
            summaryBar
            Rectangle().fill(Color.line).frame(height: 1)
            GeometryReader { geometry in
                let width = max(geometry.size.width, 1)
                VStack(spacing: 0) {
                    allDayRow(width: width)
                    ScrollViewReader { proxy in
                        ScrollView(.vertical) {
                            ZStack(alignment: .topLeading) {
                                hourLines
                                hourAnchors
                                pager(width: width) { page in column(page, width: width - timeWidth - 8) }
                                    .frame(height: hourHeight * 24)
                                hourLabels
                            }
                            .padding(.top, 8)
                            // Room for the end of the day under the last hour.
                            .padding(.bottom, 40)
                        }
                        .refreshable { await refresh() }
                        .onAppear { scrollToStart(proxy) }
                        .onChange(of: scrollRequest) { scrollToStart(proxy) }
                    }
                }
                .contentShape(Rectangle())
                .simultaneousGesture(swipe(width: width - timeWidth - 8))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: Text("Jour suivant")) { move(by: 1) }
        .accessibilityAction(named: Text("Jour précédent")) { move(by: -1) }
    }

    // MARK: The week

    private var weekStrip: some View {
        let days = Week.days(around: day, calendar: calendar)
        let marked = WeekStrip.daysWithEvents(events, among: days, calendar: calendar)
        return HStack(spacing: 0) {
            ForEach(Array(days.enumerated()), id: \.element) { index, date in
                let selected = calendar.isDate(date, inSameDayAs: day)
                let weekend = index >= 5
                Button {
                    day = calendar.startOfDay(for: date)
                } label: {
                    VStack(spacing: 4) {
                        Text(date.formatted(.dateTime.weekday(.narrow)))
                            .plimailFont(11)
                            .foregroundStyle(Color.ink3)
                        Text(date.formatted(.dateTime.day()))
                            .plimailFont(17, weight: selected ? .semibold : .regular, digits: true)
                            .foregroundStyle(selected ? Color.canvas : weekend ? Color.ink3 : Color.ink)
                            .frame(width: selected ? 38 : 32, height: 32)
                            .background(selected ? Color.ink : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                        Circle()
                            .fill(marked.contains(calendar.startOfDay(for: date)) ? Color.ink3 : Color.clear)
                            .frame(width: 5, height: 5)
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(date.formatted(.dateTime.weekday(.wide).day().month(.wide)))
                .accessibilityAddTraits(selected ? [.isButton, .isSelected] : [.isButton])
                .accessibilityIdentifier("weekDay-\(index)")
            }
        }
        .padding(.horizontal, 8)
        .padding(.top, 12)
    }

    // MARK: The bar of the day

    private var summaryBar: some View {
        let segments = DayTimeline.segments(events, on: day, calendar: calendar)
        let free = DayTimeline.freeRanges(events, on: day, calendar: calendar)
        let count = DayTimeline.count(events, on: day, calendar: calendar)
        let byId = Dictionary(events.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return VStack(alignment: .leading, spacing: 4) {
            GeometryReader { geometry in
                let width = geometry.size.width
                ZStack(alignment: .topLeading) {
                    RoundedRectangle(cornerRadius: 4).fill(Color.ink.opacity(0.07))
                    ForEach(segments) { segment in
                        let event = byId[segment.id]
                        RoundedRectangle(cornerRadius: 3)
                            .fill(event.map { tint($0).solid } ?? Color.info)
                            .opacity(event?.awaitsAnswer == true ? 0.45 : 0.85)
                            .frame(width: max(width * CGFloat(segment.length), 2), height: 8)
                            .offset(x: width * CGFloat(segment.start))
                    }
                    if isToday {
                        TimelineView(.everyMinute) { context in
                            if let position = DayTimeline.position(ofMinute: minuteOfDay(context.date)) {
                                RoundedRectangle(cornerRadius: 1)
                                    .fill(Color.agendaNow)
                                    .frame(width: 2, height: 14)
                                    .offset(x: min(max(width * CGFloat(position) - 1, 0), width - 2), y: -3)
                            }
                        }
                    }
                }
            }
            .frame(height: 8)
            .padding(.vertical, 3)
            .accessibilityHidden(true)
            HStack(spacing: 8) {
                Text(agendaDaySummary(count: count, free: free, format: timeFormat))
                    .plimailFont(12)
                    .foregroundStyle(Color.ink2)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .accessibilityIdentifier("daySummary")
                Spacer(minLength: 0)
                if !isToday {
                    Button("Aujourd'hui") {
                        day = calendar.startOfDay(for: .now)
                    }
                    .plimailFont(12, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .frame(minHeight: 28)
                    .accessibilityIdentifier("todayButton")
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 12)
    }

    // MARK: The pager

    /// The three days side by side, slid by the swipe and clipped to the width; the time column stays put.
    private func pager<Content: View>(width: CGFloat, @ViewBuilder content: @escaping (Date) -> Content) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(pages.enumerated()), id: \.element) { index, page in
                content(page)
                    .frame(width: width - timeWidth - 8)
                    .accessibilityHidden(index != 1)
            }
        }
        .offset(x: -(width - timeWidth - 8) + dragOffset)
        .frame(width: width - timeWidth - 8, alignment: .leading)
        .clipped()
        .contentShape(Rectangle())
        .padding(.leading, timeWidth)
    }

    // MARK: All day

    /// The all-day events of the day as pills across the width; no row when there are none.
    @ViewBuilder
    private func allDayRow(width: CGFloat) -> some View {
        let perPage = Dictionary(
            uniqueKeysWithValues: pages.map { ($0, DayLayout.allDay(events, on: $0, calendar: calendar)) })
        let most = perPage.values.map(\.count).max() ?? 0
        if most > 0 {
            let shown = min(most, 3)
            ZStack(alignment: .topLeading) {
                pager(width: width) { page in
                    let items = perPage[page] ?? []
                    VStack(spacing: 3) {
                        ForEach(items.prefix(3)) { event in
                            AllDayPill(event: event, tint: tint(event), size: 13)
                                .onTapGesture { open(event) }
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(agendaTitle(event))
                                .accessibilityValue(String(localized: "Toute la journée"))
                                .accessibilityAddTraits(.isButton)
                                .accessibilityAction { open(event) }
                                .accessibilityIdentifier("event-\(event.id)")
                        }
                        if items.count > 3 {
                            Text("+\(items.count - 3)")
                                .plimailFont(11, weight: .medium)
                                .foregroundStyle(Color.ink2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.leading, 4)
                        }
                    }
                    .frame(maxHeight: .infinity, alignment: .top)
                }
                Text("journée")
                    .plimailFont(10)
                    .foregroundStyle(Color.ink3)
                    .frame(width: timeWidth - 6, alignment: .trailing)
                    .padding(.top, 5)
            }
            .padding(.vertical, 4)
            .frame(height: CGFloat(shown) * 26 + (most > 3 ? 16 : 0) + 8)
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
                .frame(height: hourHeight)
            }
        }
        .padding(.leading, timeWidth)
        .accessibilityHidden(true)
    }

    /// Where `scrollTo` aims: one invisible row per hour.
    private var hourAnchors: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { hour in
                Color.clear.frame(width: 1, height: hourHeight).id(DayHourAnchor(hour: hour))
            }
        }
        .accessibilityHidden(true)
    }

    /// "08:00" on the lines, over a plain ground that keeps the neighbouring days out of the time column; the
    /// time now in coral when the day is today.
    private var hourLabels: some View {
        ZStack(alignment: .topTrailing) {
            Color.canvas
            ForEach(0..<24, id: \.self) { hour in
                Text(agendaHourLabel(hour, format: timeFormat))
                    .plimailFont(11, digits: true)
                    .foregroundStyle(Color.ink3)
                    .padding(.trailing, 8)
                    .offset(y: CGFloat(hour) * hourHeight - 7)
            }
            if isToday {
                TimelineView(.everyMinute) { context in
                    Text(agendaClock(context.date, calendar: calendar, format: timeFormat))
                        .plimailFont(11, weight: .semibold, digits: true)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .foregroundStyle(Color.agendaNow)
                        .padding(.vertical, 1)
                        .padding(.trailing, 8)
                        .frame(width: timeWidth, alignment: .trailing)
                        .background(Color.canvas)
                        .offset(y: y(ofMinute: minuteOfDay(context.date)) - 8)
                }
            }
        }
        .frame(width: timeWidth, height: hourHeight * 24, alignment: .topTrailing)
        .accessibilityHidden(true)
    }

    // MARK: A day

    private func column(_ page: Date, width: CGFloat) -> some View {
        let blocks = DayLayout.blocks(events, on: page, minimumMinutes: minimumMinutes, calendar: calendar)
        let today = calendar.isDateInToday(page)
        return ZStack(alignment: .topLeading) {
            Color.clear
                .contentShape(Rectangle())
                .onTapGesture(coordinateSpace: .local) { location in tapped(page, at: location.y) }
                .accessibilityHidden(true)
            ForEach(blocks) { block in card(block, width: width) }
            if today {
                TimelineView(.everyMinute) { context in
                    HStack(spacing: 0) {
                        Circle().fill(Color.agendaNow).frame(width: 7, height: 7)
                        Rectangle().fill(Color.agendaNow).frame(height: 1.5)
                    }
                    .offset(x: -3.5, y: y(ofMinute: minuteOfDay(context.date)) - 3.5)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
        }
        .frame(width: width, height: hourHeight * 24, alignment: .topLeading)
    }

    private func card(_ block: DayLayout.Block, width: CGFloat) -> some View {
        let event = block.event
        let tint = tint(event)
        let slot = width / CGFloat(max(block.columns, 1))
        let minutes = max(block.endMinute - block.startMinute, minimumMinutes)
        let height = CGFloat(minutes) / 60 * hourHeight
        return HStack(alignment: .top, spacing: 6) {
            RoundedRectangle(cornerRadius: 2).fill(tint.solid).frame(width: 3)
            VStack(alignment: .leading, spacing: 1) {
                Text(agendaTitle(event))
                    .plimailFont(13, weight: .semibold)
                    .foregroundStyle(tint.ink)
                    .lineLimit(height >= 56 ? 2 : 1)
                if height >= 40 {
                    Text(event.timeLabel(in: calendar))
                        .plimailFont(12, digits: true)
                        .foregroundStyle(tint.ink.opacity(0.85))
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 4)
        .padding(.trailing, 8)
        .padding(.vertical, 4)
        .frame(width: max(slot - 2, 1), height: max(height - 1, 1), alignment: .topLeading)
        .background(tint.solid.opacity(0.22), in: RoundedRectangle(cornerRadius: 6))
        .overlay {
            // An invitation not answered yet: a dashed edge, as in the other views.
            if event.awaitsAnswer {
                RoundedRectangle(cornerRadius: 6).strokeBorder(tint.solid, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
            }
        }
        .offset(x: CGFloat(block.column) * slot + 1, y: y(ofMinute: block.startMinute))
        .onTapGesture { open(event) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(agendaTitle(event))
        .accessibilityValue(event.timeLabel(in: calendar))
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { open(event) }
        .accessibilityIdentifier("event-\(event.id)")
    }

    // MARK: Geometry

    private func y(ofMinute minute: Int) -> CGFloat {
        CGFloat(minute) / 60 * hourHeight
    }

    private func minuteOfDay(_ date: Date) -> Int {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return (c.hour ?? 0) * 60 + (c.minute ?? 0)
    }

    /// A new event at the half hour that was tapped.
    private func tapped(_ page: Date, at y: CGFloat) {
        guard canCreate else { return }
        let minute = min(max(Int(y / hourHeight * 60) / 30 * 30, 0), 23 * 60 + 30)
        guard let start = calendar.date(bySettingHour: minute / 60, minute: minute % 60, second: 0, of: page) else { return }
        create(start)
    }

    /// The hour before now when the day is today, else the morning.
    private func scrollToStart(_ proxy: ScrollViewProxy) {
        let hour = isToday ? max(calendar.component(.hour, from: .now) - 1, 0) : morning
        proxy.scrollTo(DayHourAnchor(hour: min(hour, 16)), anchor: .top)
    }

    // MARK: Swiping

    private func swipe(width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12)
            .onChanged { drag in
                if axis == nil {
                    axis = abs(drag.translation.width) > abs(drag.translation.height) ? .horizontal : .vertical
                }
                guard axis == .horizontal, !settling else { return }
                dragOffset = min(max(drag.translation.width, -width), width)
            }
            .onEnded { drag in
                let horizontal = axis == .horizontal
                axis = nil
                guard horizontal, !settling else { return }
                // A third of the width, or a flick that would carry that far.
                let travelled = -drag.predictedEndTranslation.width
                let step = travelled > width / 3 ? 1 : travelled < -width / 3 ? -1 : 0
                settle(by: step, width: width)
            }
    }

    /// Slides to the day `days` away, then makes it the day without moving anything on screen.
    private func settle(by days: Int, width: CGFloat) {
        settling = true
        withAnimation(.snappy(duration: 0.25)) {
            dragOffset = -CGFloat(days) * width
        } completion: {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                if days != 0, let next = calendar.date(byAdding: .day, value: days, to: day) {
                    day = calendar.startOfDay(for: next)
                }
                dragOffset = 0
            }
            settling = false
        }
    }

    private func move(by days: Int) {
        guard let next = calendar.date(byAdding: .day, value: days, to: day) else { return }
        day = calendar.startOfDay(for: next)
    }
}

/// The id of an hour's row for `scrollTo`, a type of its own so it never matches the hours' `ForEach` ids.
private struct DayHourAnchor: Hashable {
    let hour: Int
}
