import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The "Mois" view, as Calendar draws it: the months one under the other, week by week, in a single scroll; the
/// name of each month above its first week, tall weeks with the day's number and its events as small cards under
/// it (the all-day ones as pills), cut off at the bottom of the day when there are too many. A tap on a day opens it.
struct AgendaMonthScroll: View {
    let events: [CalendarEvent]
    /// The day whose month the scroll opens on, and goes back to when `scrollRequest` changes.
    let anchor: Date
    let scrollRequest: Int
    /// The month at the top of the screen: the title, and the range the events are loaded for.
    @Binding var visibleMonth: Date
    let tint: (CalendarEvent) -> EventTint
    let open: (Date) -> Void

    /// How far the scroll reaches, in months, before and after the month it opened on; more are added at the end.
    private static let monthsBefore = 120
    private static let monthsAfter = 120
    private static let headerHeight: CGFloat = 44

    @State private var rows: [MonthRow]
    @State private var position: MonthRow?

    init(
        events: [CalendarEvent], anchor: Date, scrollRequest: Int, visibleMonth: Binding<Date>,
        tint: @escaping (CalendarEvent) -> EventTint, open: @escaping (Date) -> Void
    ) {
        self.events = events
        self.anchor = anchor
        self.scrollRequest = scrollRequest
        _visibleMonth = visibleMonth
        self.tint = tint
        self.open = open
        let months = MonthLayout.months(around: anchor, before: Self.monthsBefore, after: Self.monthsAfter)
        _rows = State(initialValue: months.flatMap(MonthRow.rows(of:)))
        _position = State(initialValue: MonthRow(month: MonthLayout.start(of: anchor), week: nil))
    }

    private var calendar: Calendar { .current }
    @Environment(\.timeFormat) private var timeFormat

    var body: some View {
        GeometryReader { geometry in
            // Tall weeks, as in Calendar: room for three or four cards under each day.
            let rowHeight = min(max((geometry.size.height / 2.3).rounded(), 150), 320)
            let cellWidth = geometry.size.width / 7
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    LazyVStack(spacing: 0) {
                        ForEach(rows) { row in
                            Group {
                                if let week = row.week {
                                    weekRow(row.month, week: week, height: rowHeight, cellWidth: cellWidth)
                                } else {
                                    monthHeader(row.month, cellWidth: cellWidth)
                                }
                            }
                            .id(row)
                        }
                    }
                    .scrollTargetLayout()
                    // Room for the "+" button under the last week.
                    .padding(.bottom, 80)
                }
                .scrollPosition(id: $position)
                .onAppear { scrollToAnchor(proxy) }
                .onChange(of: scrollRequest) { scrollToAnchor(proxy) }
                .onChange(of: position) { _, row in
                    guard let row else { return }
                    if row.month != visibleMonth { visibleMonth = row.month }
                    extendIfNeeded(near: row.month)
                }
            }
        }
    }

    private func scrollToAnchor(_ proxy: ScrollViewProxy) {
        let month = MonthLayout.start(of: anchor, calendar: calendar)
        proxy.scrollTo(MonthRow(month: month, week: nil), anchor: .top)
        if month != visibleMonth { visibleMonth = month }
    }

    /// Two years more once the scroll comes within a year of its end. Only at the end: rows added above the
    /// screen would move it.
    private func extendIfNeeded(near month: Date) {
        guard let last = rows.last?.month,
            let limit = calendar.date(byAdding: .month, value: -12, to: last),
            month >= limit
        else { return }
        let more = (1...24).compactMap { calendar.date(byAdding: .month, value: $0, to: last) }
        rows += more.flatMap(MonthRow.rows(of:))
    }

    // MARK: Rows

    /// The month's name over the column of its first day; the year too when it is not this year's.
    private func monthHeader(_ month: Date, cellWidth: CGFloat) -> some View {
        let thisYear = calendar.isDate(month, equalTo: .now, toGranularity: .year)
        let thisMonth = calendar.isDate(month, equalTo: .now, toGranularity: .month)
        let name = (thisYear
            ? month.formatted(.dateTime.month(.wide))
            : month.formatted(.dateTime.month(.wide).year())).capitalizedFirst
        let lead = CGFloat(MonthLayout.weekdayIndex(of: month, calendar: calendar))
        return Text(name)
            .plimailFont(20, weight: .semibold)
            .foregroundStyle(thisMonth ? Color.agendaToday : Color.ink)
            .lineLimit(1)
            .padding(.leading, min(lead * cellWidth, cellWidth * 4) + 6)
            .frame(maxWidth: .infinity, minHeight: Self.headerHeight, maxHeight: Self.headerHeight, alignment: .bottomLeading)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private func weekRow(_ month: Date, week: Int, height: CGFloat, cellWidth: CGFloat) -> some View {
        let weeks = MonthLayout.weeks(of: month, calendar: calendar)
        let days: [Date?] = week < weeks.count ? weeks[week] : Array(repeating: nil, count: 7)
        return VStack(spacing: 0) {
            Rectangle().fill(Color.line).frame(height: 0.5)
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { index in
                    if let day = days[index] {
                        dayCell(day, width: cellWidth, height: height)
                    } else {
                        Color.clear.frame(width: cellWidth, height: height)
                    }
                }
            }
        }
    }

    private func dayCell(_ day: Date, width: CGFloat, height: CGFloat) -> some View {
        let today = calendar.isDateInToday(day)
        let weekend = MonthLayout.weekdayIndex(of: day, calendar: calendar) >= 5
        let items = events.filter { $0.occurs(on: day, in: calendar) }
            .sorted { a, b in
                if a.allDay != b.allDay { return a.allDay }
                return a.start != b.start ? a.start < b.start : a.summary < b.summary
            }
        return Button { open(day) } label: {
            VStack(spacing: 4) {
                Text(day.formatted(.dateTime.day()))
                    .plimailFont(20, weight: .semibold, digits: true)
                    .foregroundStyle(today ? Color.canvas : weekend ? Color.ink3 : Color.ink)
                    .frame(width: 38, height: 38)
                    .background(today ? Color.agendaToday : Color.clear, in: Circle())
                    .padding(.top, 6)
                ForEach(items) { event in
                    if event.allDay {
                        AllDayPill(event: event, tint: tint(event), size: 11)
                    } else {
                        timedCard(event)
                    }
                }
            }
            .padding(.horizontal, 2)
            .frame(width: width, height: height, alignment: .top)
            .clipped()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(day.formatted(.dateTime.weekday(.wide).day().month(.wide)))
        .accessibilityValue(items.map(agendaTitle).joined(separator: ", "))
        .accessibilityAddTraits(today ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(today ? "agendaToday" : "")
    }

    /// A timed event: its title on two lines, then its start.
    private func timedCard(_ event: CalendarEvent) -> some View {
        let tint = tint(event)
        return VStack(alignment: .leading, spacing: 0) {
            Text(agendaTitle(event))
                .plimailFont(11, weight: .semibold)
                .foregroundStyle(tint.ink)
                .lineLimit(2)
            Text(agendaClock(event.start, calendar: calendar, format: timeFormat))
                .plimailFont(11, digits: true)
                .foregroundStyle(tint.ink.opacity(0.85))
                .lineLimit(1)
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.fill, in: RoundedRectangle(cornerRadius: 5))
        .overlay {
            if event.awaitsAnswer {
                RoundedRectangle(cornerRadius: 5).strokeBorder(tint.solid, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
            }
        }
    }
}

/// A row of the month scroll: a month's name (`week` nil) or one of its weeks.
private struct MonthRow: Hashable, Identifiable {
    let month: Date
    let week: Int?

    var id: Self { self }

    /// The name, then each week, of the month that starts on `month`.
    static func rows(of month: Date) -> [MonthRow] {
        let calendar = Calendar.current
        let days = calendar.range(of: .day, in: .month, for: month)?.count ?? 30
        let lead = MonthLayout.weekdayIndex(of: month, calendar: calendar)
        let weeks = (lead + days + 6) / 7
        return [MonthRow(month: month, week: nil)] + (0..<weeks).map { MonthRow(month: month, week: $0) }
    }
}
