import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The "Planning" view: from this week on, a card per week (its days as bars of their load), then the days that have
/// something as solid cards in their calendar's colour, the all-day ones first, and the empty days gathered in one
/// line. Reaching the end loads the weeks after, up to a year ahead. A tap on a card opens the event; the pinch goes
/// back to the grid views (AgendaView).
struct AgendaListView: View {
    let events: [CalendarEvent]
    /// The day after the last one loaded: the list stops there until more is asked for.
    let horizon: Date
    /// The events up to `horizon` are on screen (false while a range is loading).
    let ready: Bool
    let failed: Bool
    /// No more is loaded past `horizon`.
    let atEnd: Bool
    /// Bumped by "Aujourd'hui": back to the top.
    let scrollRequest: Int
    /// Today, the first day, is at the top of the screen.
    @Binding var atTop: Bool
    let color: (CalendarEvent) -> Color
    let calendarName: (CalendarEvent) -> String?
    let open: (CalendarEvent) -> Void
    let loadMore: () -> Void
    let refresh: () async -> Void

    private var calendar: Calendar { .current }
    @Environment(\.timeFormat) private var timeFormat
    @State private var now = Date()

    private struct WeekDay: Identifiable {
        let date: Date
        let count: Int
        /// Past the loaded range: not known yet, so neither a bar nor a free day.
        let loaded: Bool
        var id: Date { date }
    }

    private enum Block: Identifiable {
        case week(start: Date, days: [WeekDay])
        case day(date: Date, events: [CalendarEvent])
        case free(from: Date, to: Date, count: Int)

        var id: Anchor {
            switch self {
            case .week(let start, _): .week(start)
            case .day(let date, _): .day(date)
            case .free(let from, _, _): .day(from)
            }
        }
    }

    private enum Anchor: Hashable {
        case top
        case week(Date)
        case day(Date)
    }

    /// The blocks in order, and where each day of the weeks shown is to be found (a tap on its bar scrolls there).
    private func layout() -> (blocks: [Block], anchors: [Date: Anchor], hasEvents: Bool) {
        let today = calendar.startOfDay(for: .now)
        var blocks: [Block] = []
        var anchors: [Date: Anchor] = [:]
        var any = false
        var weekStart = Week.days(around: today, calendar: calendar).first ?? today
        while weekStart < horizon {
            let week = (0..<7).compactMap { calendar.date(byAdding: .day, value: $0, to: weekStart) }
            let perDay = week.map { day -> (Date, [CalendarEvent]) in
                guard day >= today, day < horizon else { return (day, []) }
                let items = events.filter { $0.occurs(on: day, in: calendar) }
                    .sorted { a, b in
                        if a.allDay != b.allDay { return a.allDay }
                        return a.start != b.start ? a.start < b.start : agendaTitle(a) < agendaTitle(b)
                    }
                return (day, items)
            }
            blocks.append(
                .week(
                    start: weekStart,
                    days: perDay.map { WeekDay(date: $0.0, count: $0.1.count, loaded: $0.0 < horizon) }))
            var run: [Date] = []
            func flush() {
                guard let first = run.first, let last = run.last else { return }
                blocks.append(.free(from: first, to: last, count: run.count))
                for day in run { anchors[day] = .day(first) }
                run = []
            }
            for (day, items) in perDay {
                if day < today {
                    anchors[day] = .week(weekStart)
                } else if day >= horizon {
                    continue
                } else if items.isEmpty, !calendar.isDateInToday(day) {
                    run.append(day)
                } else {
                    flush()
                    any = any || !items.isEmpty
                    blocks.append(.day(date: day, events: items))
                    anchors[day] = .day(day)
                }
            }
            flush()
            guard let next = calendar.date(byAdding: .day, value: 7, to: weekStart) else { break }
            weekStart = next
        }
        return (blocks, anchors, any)
    }

    var body: some View {
        let (blocks, anchors, hasEvents) = layout()
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 0).id(Anchor.top)
                        .onGeometryChange(for: Bool.self) { $0.frame(in: .scrollView).minY > -24 } action: { atTop = $0 }
                        .onDisappear { atTop = false }
                    ForEach(blocks) { block in
                        switch block {
                        case .week(let start, let days):
                            weekCard(start: start, days: days) { day in
                                guard let target = anchors[day] else { return }
                                withAnimation { proxy.scrollTo(target, anchor: .top) }
                            }
                            .id(block.id)
                        case .day(let date, let items):
                            dayBlock(date, items).id(block.id)
                        case .free(let from, let to, let count):
                            freeRun(from: from, to: to, count: count).id(block.id)
                        }
                    }
                    footer(empty: !hasEvents)
                }
                // Room for the docked bar under the last row.
                .padding(.bottom, ShellBar.contentHeight + 8)
            }
            .refreshable { await refresh() }
            .reportsScroll()
            .onChange(of: scrollRequest) { withAnimation { proxy.scrollTo(Anchor.top, anchor: .top) } }
        }
        .overlay(alignment: .top) { Rectangle().fill(Color.line).frame(height: 1) }
        .onReceive(Timer.publish(every: 60, on: .main, in: .common).autoconnect()) { now = $0 }
    }

    private struct FooterKey: Hashable {
        let horizon: Date
        let ready: Bool
    }

    // MARK: Week

    /// "14 – 20 déc.", "28 déc. – 3 janv." and the year when it is not this one.
    private func weekTitle(_ start: Date) -> String {
        let end = calendar.date(byAdding: .day, value: 6, to: start) ?? start
        let sameMonth = calendar.isDate(start, equalTo: end, toGranularity: .month)
        let first = sameMonth ? start.formatted(.dateTime.day()) : start.formatted(.dateTime.day().month(.abbreviated))
        var last = end.formatted(.dateTime.day().month(.abbreviated))
        if !calendar.isDate(end, equalTo: .now, toGranularity: .year) { last += " " + end.formatted(.dateTime.year()) }
        return "\(first) – \(last)"
    }

    private func freeDays(_ count: Int) -> String {
        switch count {
        case 0: String(localized: "Aucun jour libre")
        case 1: String(localized: "1 jour libre")
        default: String(localized: "\(count) jours libres")
        }
    }

    private func weekCard(start: Date, days: [WeekDay], select: @escaping (Date) -> Void) -> some View {
        let today = calendar.startOfDay(for: .now)
        let free = days.filter { $0.loaded && $0.date >= today && $0.count == 0 }.count
        let busiest = days.map(\.count).max() ?? 0
        return VStack(spacing: 8) {
            HStack {
                Text(weekTitle(start))
                    .plimailFont(13, weight: .semibold)
                    .foregroundStyle(Color.ink)
                Spacer(minLength: 8)
                Text(freeDays(free))
                    .plimailFont(13, weight: .medium)
                    .foregroundStyle(Color.ink2)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            HStack(spacing: 8) {
                ForEach(days) { day in
                    bar(day, today: today, busiest: busiest, select: select)
                }
            }
            .frame(height: 46)
        }
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 10)
        .background(Color.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Color.line, lineWidth: 1) }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 4)
    }

    private func bar(_ day: WeekDay, today: Date, busiest: Int, select: @escaping (Date) -> Void) -> some View {
        let isToday = calendar.isDate(day.date, inSameDayAs: today)
        let empty = day.count == 0
        let height = empty ? 10 : min(29, CGFloat(8 + day.count * 4))
        let name = day.date.formatted(.dateTime.weekday(.wide).day().month(.wide))
        let state =
            !day.loaded ? "" : empty ? String(localized: "libre") : day.count == 1 ? String(localized: "1 événement") : String(localized: "\(day.count) événements")
        return Button { select(day.date) } label: {
            VStack(spacing: 4) {
                Spacer(minLength: 0)
                Group {
                    if empty || !day.loaded {
                        RoundedRectangle(cornerRadius: 5)
                            .strokeBorder(Color.lineStrong, style: StrokeStyle(lineWidth: 1.5, dash: [3, 2.5]))
                    } else {
                        RoundedRectangle(cornerRadius: 5).fill(isToday ? Color.ink : Color.lineStrong)
                    }
                }
                .frame(height: height)
                Text(day.date.formatted(.dateTime.weekday(.narrow)))
                    .plimailFont(11, weight: isToday ? .bold : .medium)
                    .foregroundStyle(isToday ? Color.ink : Color.ink3)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!day.loaded)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(state)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("planningBar")
    }

    // MARK: Days

    /// "Mercredi 16", with "Aujourd'hui" in a pill, or a quiet "demain".
    private func dayBlock(_ day: Date, _ items: [CalendarEvent]) -> some View {
        let isToday = calendar.isDateInToday(day)
        let title = day.formatted(.dateTime.weekday(.wide).day())
        let nowAt = isToday ? nowSlot(in: items) : nil
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(title.prefix(1).uppercased() + title.dropFirst())
                    .plimailFont(15, weight: .bold)
                    .foregroundStyle(Color.ink)
                if isToday {
                    Text("Aujourd'hui")
                        .plimailFont(11.5, weight: .semibold)
                        .foregroundStyle(Color.canvas)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(Color.ink, in: Capsule())
                } else if calendar.isDateInTomorrow(day) {
                    Text("demain")
                        .plimailFont(13, weight: .medium)
                        .foregroundStyle(Color.ink2)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 6)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            VStack(spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, event in
                    if nowAt == index { nowLine }
                    card(event, on: day)
                }
                if nowAt == items.count { nowLine }
            }
            .padding(.horizontal, 16)
        }
    }

    /// Where the "now" line goes among today's events: before the first timed one that starts later.
    private func nowSlot(in items: [CalendarEvent]) -> Int {
        items.firstIndex { !$0.allDay && $0.start > now } ?? items.count
    }

    private var nowLine: some View {
        let time = agendaClock(now, calendar: calendar, format: timeFormat)
        return HStack(spacing: 0) {
            Text(time)
                .plimailFont(11.5, weight: .bold, digits: true)
                .foregroundStyle(Color.canvas)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Color.warning, in: Capsule())
            ZStack(alignment: .trailing) {
                Rectangle().fill(Color.warning).frame(height: 2)
                Circle().fill(Color.warning).frame(width: 8, height: 8)
            }
        }
        .frame(height: 20)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(String(localized: "Maintenant"))
        .accessibilityValue(time)
    }

    private func freeRun(from: Date, to: Date, count: Int) -> some View {
        let range =
            count == 1
            ? from.formatted(.dateTime.weekday(.abbreviated).day())
            : "\(from.formatted(.dateTime.weekday(.abbreviated).day())) – \(to.formatted(.dateTime.weekday(.abbreviated).day()))"
        return HStack {
            Text(freeDays(count))
                .plimailFont(13, weight: .semibold)
                .foregroundStyle(Color.ink)
            Spacer(minLength: 8)
            Text(range)
                .plimailFont(13)
                .foregroundStyle(Color.ink2)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .overlay {
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(Color.lineStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 2)
        .accessibilityElement(children: .combine)
    }

    // MARK: Cards

    private func card(_ event: CalendarEvent, on day: Date) -> some View {
        let time = time(of: event, on: day)
        let place = event.location?.trimmingCharacters(in: .whitespaces) ?? ""
        let tint = color(event)
        let wholeDay = event.allDay || time == String(localized: "Toute la journée")
        let pending = event.awaitsAnswer
        let ground = PlanningTint.fill(tint)
        let past = !wholeDay && calendar.isDateInToday(day) && event.end <= now && event.end > event.start
        let ink: Color = pending ? .ink : PlanningTint.text
        return Button { open(event) } label: {
            Group {
                if wholeDay {
                    HStack {
                        Text(agendaTitle(event))
                            .plimailFont(15, weight: .semibold)
                            .lineLimit(2)
                        Spacer(minLength: 8)
                        Text(pending ? String(localized: "à répondre") : String(localized: "journée"))
                            .plimailFont(12.5, weight: .medium)
                            .opacity(0.9)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                } else {
                    HStack(alignment: .center, spacing: 10) {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(agendaTitle(event))
                                .plimailFont(15, weight: .semibold)
                                .lineLimit(2)
                            let sub = [place, pending ? String(localized: "à répondre") : ""].filter { !$0.isEmpty }
                            if !sub.isEmpty {
                                Text(sub.joined(separator: " · "))
                                    .plimailFont(12.5)
                                    .opacity(0.88)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 0)
                        VStack(alignment: .trailing, spacing: 0) {
                            Text(agendaClock(max(event.start, calendar.startOfDay(for: day)), calendar: calendar, format: timeFormat))
                                .plimailFont(13, weight: .semibold, digits: true)
                            if let end = endLabel(of: event, on: day) {
                                Text(end)
                                    .plimailFont(12, digits: true)
                                    .opacity(0.8)
                            }
                        }
                        .fixedSize()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
                }
            }
            .foregroundStyle(ink)
            .background {
                if pending {
                    PlanningHatch(color: tint).clipShape(RoundedRectangle(cornerRadius: 12))
                } else {
                    RoundedRectangle(cornerRadius: 12).fill(ground)
                }
            }
            .overlay {
                if pending {
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(tint, style: StrokeStyle(lineWidth: 1.5, dash: [5, 3]))
                }
            }
            .opacity(past ? 0.85 : 1)
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(agendaTitle(event))
        .accessibilityValue(
            [time, place, pending ? String(localized: "Invitation en attente de réponse") : "",
             calendarName(event) ?? ""]
                .filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("event-\(event.id)")
    }

    /// The end of the part of the event on `day`, when it has one that is not midnight of the next day's start.
    private func endLabel(of event: CalendarEvent, on day: Date) -> String? {
        let dayStart = calendar.startOfDay(for: day)
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) ?? dayStart
        guard event.end > max(event.start, dayStart) else { return nil }
        return agendaClock(min(event.end, dayEnd), calendar: calendar, format: timeFormat)
    }

    /// The part of the event on `day`: "09:00 – 10:00", or "Toute la journée" when it covers the whole day.
    private func time(of event: CalendarEvent, on day: Date) -> String {
        if event.allDay { return String(localized: "Toute la journée") }
        let dayStart = calendar.startOfDay(for: day)
        let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) ?? dayStart
        let start = max(event.start, dayStart)
        let end = min(event.end, dayEnd)
        if start <= dayStart, end >= dayEnd { return String(localized: "Toute la journée") }
        if end <= start { return agendaClock(start, calendar: calendar, format: timeFormat) }
        return timeFormat.range(start, end, timeZone: calendar.timeZone)
    }

    /// The end of the list: loading the next weeks while it is on screen, then the last day reached.
    @ViewBuilder
    private func footer(empty: Bool) -> some View {
        VStack(spacing: 8) {
            if failed {
                Text("Impossible de charger l'agenda.")
                    .plimailFont(15)
                    .foregroundStyle(Color.ink2)
            } else if !ready || !atEnd {
                ProgressView().tint(Color.ink2)
            } else {
                let last = calendar.date(byAdding: .day, value: -1, to: horizon) ?? horizon
                Text(
                    empty
                        ? String(localized: "Aucun événement d'ici au \(last.formatted(.dateTime.day().month(.wide).year())).")
                        : String(localized: "Rien d'autre d'ici au \(last.formatted(.dateTime.day().month(.wide).year())).")
                )
                .plimailFont(13)
                .foregroundStyle(Color.ink2)
                .multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 64)
        .padding(.horizontal, 16)
        .padding(.top, 12)
        // Shown again for each new horizon, so a list that still ends on screen keeps asking for more.
        .id(FooterKey(horizon: horizon, ready: ready))
        .onAppear { if ready, !failed, !atEnd { loadMore() } }
    }
}

/// The colours of a planning card: the calendar's colour darkened until white text reads on it (a deeper one still in
/// the dark theme, where a bright block would glare), and the text on it.
enum PlanningTint {
    static let text = Color(
        uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.957, green: 0.965, blue: 0.973, alpha: 1) : .white })

    static func fill(_ base: Color) -> Color {
        Color(
            uiColor: UIColor { traits in
                let dark = traits.userInterfaceStyle == .dark
                return darkened(UIColor(base).resolvedColor(with: traits), start: dark ? 0.42 : 0.88, dark: dark)
            })
    }

    static func darkened(_ base: UIColor, start: CGFloat, dark: Bool) -> UIColor {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        base.getRed(&r, green: &g, blue: &b, alpha: &a)
        let text: CGFloat = dark ? 0.965 : 1
        var t = start
        while true {
            let (cr, cg, cb) = (r * t, g * t, b * t)
            if contrast(text, luminance(cr, cg, cb)) >= 4.8 || t <= 0.15 {
                return UIColor(red: cr, green: cg, blue: cb, alpha: 1)
            }
            t -= 0.04
        }
    }

    private static func luminance(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CGFloat {
        func lin(_ c: CGFloat) -> CGFloat { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    }

    private static func contrast(_ text: CGFloat, _ luminance: CGFloat) -> CGFloat {
        let t = text <= 0.03928 ? text / 12.92 : pow((text + 0.055) / 1.055, 2.4)
        return (t + 0.05) / (luminance + 0.05)
    }
}

/// An invitation not answered yet: diagonal stripes of the calendar's colour over nothing.
struct PlanningHatch: View {
    let color: Color

    var body: some View {
        Canvas { context, size in
            let step: CGFloat = 12
            var x = -size.height
            while x < size.width {
                var path = Path()
                path.move(to: CGPoint(x: x, y: size.height))
                path.addLine(to: CGPoint(x: x + size.height, y: 0))
                context.stroke(path, with: .color(color.opacity(0.16)), lineWidth: step / 2)
                x += step * 1.414
            }
        }
    }
}
