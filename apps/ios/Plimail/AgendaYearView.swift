import SwiftUI

/// The year view, reached by pinching out of the month view, as on Calendar: a big year, then its twelve months as
/// small calendars in three columns, the years one under the other in a continuous scroll. Today is on a disc; a tap
/// on a month, or a pinch opening the fingers over it, goes back to the month view on it.
struct AgendaYearView: View {
    /// The year at the top of the screen: the title above follows it.
    @Binding var year: Int
    let scrollRequest: Int
    /// Where the small months are, for the pinch that zooms on one.
    let targets: AgendaZoomTargets
    /// A tap on a month, or on a year's title.
    let open: (Date) -> Void

    private static let yearsAround = 40
    @State private var position: Int?
    @State private var years: [Int]

    init(year: Binding<Int>, scrollRequest: Int, targets: AgendaZoomTargets, open: @escaping (Date) -> Void) {
        _year = year
        self.scrollRequest = scrollRequest
        self.targets = targets
        self.open = open
        let now = year.wrappedValue
        _years = State(initialValue: Array((now - Self.yearsAround)...(now + Self.yearsAround)))
        _position = State(initialValue: now)
    }

    private var calendar: Calendar { .current }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical) {
                LazyVStack(spacing: 0) {
                    ForEach(years, id: \.self) { value in
                        yearBlock(value)
                    }
                }
                .scrollTargetLayout()
                .padding(.bottom, 150)
            }
            .scrollPosition(id: $position, anchor: .top)
            .reportsScroll()
            .onChange(of: position) { _, now in
                if let now, now != year { year = now }
            }
            .onChange(of: scrollRequest) {
                let thisYear = calendar.component(.year, from: .now)
                withAnimation(.snappy) { proxy.scrollTo(thisYear, anchor: .top) }
            }
        }
        .accessibilityIdentifier("agendaYear")
    }

    private func yearBlock(_ value: Int) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                open(Self.month(of: value, calendar: calendar))
            } label: {
                Text(String(value))
                    .plimailFont(22, weight: .semibold, digits: true)
                    .foregroundStyle(Color.ink)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            let columns = Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: 3)
            LazyVGrid(columns: columns, spacing: 18) {
                ForEach(1...12, id: \.self) { month in
                    if let start = calendar.date(from: DateComponents(year: value, month: month, day: 1)) {
                        Button { open(start) } label: { MiniMonth(start: start) }
                            .buttonStyle(.plain)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(start.formatted(.dateTime.month(.wide).year()).capitalizedFirst)
                            .accessibilityAddTraits(.isButton)
                            .zoomTarget(targets, \.months, start)
                    }
                }
            }
            .padding(.horizontal, 16)
        }
        .padding(.bottom, 24)
        .id(value)
    }

    /// Where a tap on a year's title goes: this month in the current year, January in the others.
    private static func month(of year: Int, calendar: Calendar) -> Date {
        let now = Date.now
        let month = calendar.component(.year, from: now) == year ? calendar.component(.month, from: now) : 1
        return calendar.date(from: DateComponents(year: year, month: month, day: 1)) ?? now
    }
}

/// One month of the year view: its name, then the days in rows of seven, Monday first.
private struct MiniMonth: View {
    let start: Date
    private var calendar: Calendar { .current }

    var body: some View {
        let current = calendar.isDate(start, equalTo: .now, toGranularity: .month)
        let days = calendar.range(of: .day, in: .month, for: start)?.count ?? 30
        // Monday is 0.
        let lead = (calendar.component(.weekday, from: start) + 5) % 7
        let rows = (lead + days + 6) / 7
        VStack(alignment: .leading, spacing: 4) {
            Text(start.formatted(.dateTime.month(.wide)).capitalizedFirst)
                .plimailFont(15, weight: .semibold)
                .foregroundStyle(Color.ink)
                .lineLimit(1)
                .padding(.bottom, 2)
            ForEach(0..<rows, id: \.self) { row in
                HStack(spacing: 0) {
                    ForEach(0..<7, id: \.self) { column in
                        let day = row * 7 + column - lead + 1
                        let valid = day >= 1 && day <= days
                        let weekend = valid
                            && (calendar.date(byAdding: .day, value: day - 1, to: start)).map(calendar.isDateInWeekend) == true
                        cell(day, valid: valid, current: current, weekend: weekend)
                    }
                }
            }
        }
    }

    private func cell(_ day: Int, valid: Bool, current: Bool, weekend: Bool) -> some View {
        let today = valid && current && calendar.component(.day, from: .now) == day
        return Text(valid ? "\(day)" : "")
            .font(.system(size: 9, weight: today ? .bold : .medium).monospacedDigit())
            // Too small for a wash: the weekend's days are in the grey ink.
            .foregroundStyle(today ? Color.canvas : weekend ? Color.ink2 : Color.ink)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .frame(maxWidth: .infinity, minHeight: 15)
            .background {
                if today { Circle().fill(Color.agendaToday).frame(width: 17, height: 17) }
            }
    }
}
