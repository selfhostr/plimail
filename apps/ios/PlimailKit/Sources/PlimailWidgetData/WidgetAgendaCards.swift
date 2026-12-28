public import Foundation

// What the "Aujourd'hui" and "Semaine" widgets draw, worked out here so that it is tested on Linux: which calendars
// a widget shows (its configuration), one card per event even when two calendars hold the same one, and where each
// event's bar goes in the seven columns of the week.

/// The calendars a widget shows, as its configuration chose them.
public struct WidgetAgendaFilter: Sendable, Equatable {
    /// Nil: every account ("Tous"). Otherwise the accounts chosen ("Certains"), lowercased.
    public var accountIds: Set<String>?
    /// Nil or empty: every calendar of those accounts and every shared one. Otherwise only the ticked ones, lowercased.
    public var calendarIds: Set<String>?

    public static let everything = WidgetAgendaFilter(accountIds: nil, calendarIds: nil)

    public init(accountIds: Set<String>?, calendarIds: Set<String>?) {
        self.accountIds = accountIds.map { Set($0.map { $0.lowercased() }) }
        self.calendarIds = calendarIds.map { Set($0.map { $0.lowercased() }) }
    }

    public var isEverything: Bool { accountIds == nil && (calendarIds?.isEmpty ?? true) }

    /// Whether an event of `calendar` is shown. A shared calendar is outside the accounts: only the ticks choose it.
    /// An event whose calendar is not known (a snapshot of an older build) is shown only when nothing is chosen.
    public func includes(calendarId: String?, calendars: [WidgetSnapshot.AgendaCalendar]) -> Bool {
        if isEverything { return true }
        guard let id = calendarId?.lowercased() else { return false }
        if let ticked = calendarIds, !ticked.isEmpty, !ticked.contains(id) { return false }
        guard let accountIds else { return true }
        guard let calendar = calendars.first(where: { $0.id.lowercased() == id }) else { return false }
        if calendar.shared { return true }
        return calendar.accountId.map { accountIds.contains($0.lowercased()) } ?? false
    }
}

/// One card: an event, once, with the colours of every calendar that holds it.
public struct WidgetAgendaItem: Sendable, Equatable, Identifiable {
    /// The first copy met, by start.
    public var event: WidgetSnapshot.Event
    /// The calendars' `#rrggbb`, distinct, two at most: two split the card diagonally.
    public var colors: [String]
    /// The calendars that hold it, in the order met.
    public var calendarIds: [String]

    public var id: String { event.id }

    public init(event: WidgetSnapshot.Event, colors: [String], calendarIds: [String]) {
        self.event = event
        self.colors = colors
        self.calendarIds = calendarIds
    }

    /// The same event in two calendars (one copied or invited into both): the same UID at the same start (a recurring
    /// event shares its UID between its occurrences), or the same title, start, end and all-day flag. Two events of
    /// the same calendar are two events, however alike.
    public static func isSameEvent(_ a: WidgetSnapshot.Event, _ b: WidgetSnapshot.Event) -> Bool {
        if let x = a.calendarId?.lowercased(), let y = b.calendarId?.lowercased(), x == y { return false }
        guard a.start == b.start else { return false }
        if let x = a.uid?.trimmingCharacters(in: .whitespaces), !x.isEmpty, x == b.uid?.trimmingCharacters(in: .whitespaces) {
            return true
        }
        return a.end == b.end && a.allDay == b.allDay && normalizedTitle(a.title) == normalizedTitle(b.title)
    }

    /// Case, accents and spaces aside: "Point  hebdo " is "point hebdo".
    static func normalizedTitle(_ title: String) -> String {
        title.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// The events as cards, in their order: a duplicate of an earlier event joins its card.
    public static func merging(_ events: [WidgetSnapshot.Event]) -> [WidgetAgendaItem] {
        var items: [WidgetAgendaItem] = []
        for event in events {
            let calendar = event.calendarId?.lowercased()
            // A card that already has this event's calendar is another event of it.
            if let index = items.firstIndex(where: { item in
                !(calendar.map { id in item.calendarIds.contains { $0.lowercased() == id } } ?? false)
                    && isSameEvent(item.event, event)
            }) {
                if let calendar = event.calendarId { items[index].calendarIds.append(calendar) }
                if let color = event.color, items[index].colors.count < 2,
                    !items[index].colors.contains(where: { $0.lowercased() == color.lowercased() })
                {
                    items[index].colors.append(color)
                }
            } else {
                items.append(
                    WidgetAgendaItem(
                        event: event, colors: event.color.map { [$0] } ?? [], calendarIds: event.calendarId.map { [$0] } ?? []))
            }
        }
        return items
    }
}

extension WidgetSnapshot {
    /// The coming events of the calendars `filter` shows, one card per event, by start.
    public func agendaItems(at now: Date, filter: WidgetAgendaFilter = .everything, limit: Int) -> [WidgetAgendaItem] {
        let known = calendars ?? []
        let shown = upcoming(at: now, limit: Self.eventLimit).filter {
            filter.includes(calendarId: $0.calendarId, calendars: known)
        }
        return Array(WidgetAgendaItem.merging(shown).prefix(max(limit, 0)))
    }
}

// MARK: Week

/// An event's bar in a day's column.
public struct WidgetWeekBar: Sendable, Equatable {
    public var item: WidgetAgendaItem
    /// From the top of the column, as a fraction of its height: 0 is the first hour shown.
    public var top: Double
    /// A fraction of the column's height, never under the minimum, so that a short event still shows.
    public var height: Double
    /// Events at the same time share the column's width: this one's place, from the left, among `lanes`.
    public var lane: Int
    public var lanes: Int

    public init(item: WidgetAgendaItem, top: Double, height: Double, lane: Int, lanes: Int) {
        self.item = item
        self.top = top
        self.height = height
        self.lane = lane
        self.lanes = lanes
    }
}

/// A day's column.
public struct WidgetWeekDay: Sendable, Equatable, Identifiable {
    /// Its midnight.
    public var day: Date
    /// Its all-day events, over the column.
    public var allDay: [WidgetAgendaItem]
    /// Its timed events, by top.
    public var bars: [WidgetWeekBar]
    /// The timed events left out: more at the same time than the column has lanes.
    public var hidden: Int

    public var id: Date { day }

    public init(day: Date, allDay: [WidgetAgendaItem], bars: [WidgetWeekBar], hidden: Int) {
        self.day = day
        self.allDay = allDay
        self.bars = bars
        self.hidden = hidden
    }
}

/// The seven columns of the "Semaine" widget, all over the same hours.
public struct WidgetWeek: Sendable, Equatable {
    /// The hour at the top of every column.
    public var firstHour: Int
    /// The hour at the bottom (24: midnight).
    public var lastHour: Int
    public var days: [WidgetWeekDay]

    public init(firstHour: Int, lastHour: Int, days: [WidgetWeekDay]) {
        self.firstHour = firstHour
        self.lastHour = lastHour
        self.days = days
    }

    /// The days from `now`'s on, each a column. The hours are `hours`, widened to the earliest start and the latest
    /// end of the week. An event over midnight has a bar in each day; one that ends at midnight ends that day. A
    /// bar is `minimumHeight` at least, pulled up when that would pass the bottom; bars that overlap share the
    /// width, `maxLanes` of them at most, and the others are counted in `hidden`.
    public static func layout(
        _ items: [WidgetAgendaItem], from now: Date, days: Int = 7, hours: ClosedRange<Int> = 8...20,
        minimumHeight: Double = 0.08, maxLanes: Int = 3, calendar: Calendar = .current
    ) -> WidgetWeek {
        let first = calendar.startOfDay(for: now)
        let starts = (0..<max(days, 0)).compactMap { calendar.date(byAdding: .day, value: $0, to: first) }

        struct Piece {
            var item: WidgetAgendaItem
            var from: Double
            var to: Double
        }
        var allDay: [[WidgetAgendaItem]] = []
        var pieces: [[Piece]] = []
        var earliest = Double(hours.lowerBound)
        var latest = Double(hours.upperBound)
        for dayStart in starts {
            guard let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) else { continue }
            var whole: [WidgetAgendaItem] = []
            var timed: [Piece] = []
            for item in items {
                let event = item.event
                let instant = event.end <= event.start
                guard event.start < dayEnd, event.end > dayStart || (instant && event.start >= dayStart) else { continue }
                if event.allDay {
                    whole.append(item)
                    continue
                }
                let from = hour(of: max(event.start, dayStart), in: dayStart, end: dayEnd, calendar: calendar)
                let to = instant ? from : hour(of: min(event.end, dayEnd), in: dayStart, end: dayEnd, calendar: calendar)
                timed.append(Piece(item: item, from: from, to: to))
                earliest = min(earliest, from.rounded(.down))
                latest = max(latest, to.rounded(.up))
            }
            allDay.append(whole)
            pieces.append(timed)
        }
        let top = Int(max(0, min(earliest, 23)))
        let bottom = Int(min(24, max(latest, Double(top + 1))))
        let span = Double(bottom - top)
        let lanesAllowed = max(maxLanes, 1)
        let shortest = min(max(minimumHeight, 0), 1)

        var columns: [WidgetWeekDay] = []
        for (index, dayStart) in starts.enumerated() where index < pieces.count {
            let placed = pieces[index].map { piece -> (Piece, Double, Double) in
                let height = max((piece.to - piece.from) / span, shortest)
                let start = max(0, min((piece.from - Double(top)) / span, 1 - height))
                return (piece, start, height)
            }
            .sorted { ($0.1, -$0.2) < ($1.1, -$1.2) }

            var bars: [WidgetWeekBar] = []
            var hidden = 0
            // Overlapping bars make a cluster; each takes the first lane free at its top.
            var cluster: [WidgetWeekBar] = []
            var laneEnds: [Double] = []
            var clusterEnd = -1.0
            func close() {
                let count = min(laneEnds.count, lanesAllowed)
                bars += cluster.map { var bar = $0; bar.lanes = count; return bar }
                cluster = []
                laneEnds = []
            }
            for (piece, start, height) in placed {
                if start >= clusterEnd - 1e-9 { close() }
                let lane = laneEnds.firstIndex { $0 <= start + 1e-9 } ?? laneEnds.count
                if lane == laneEnds.count { laneEnds.append(start + height) } else { laneEnds[lane] = start + height }
                clusterEnd = max(clusterEnd, start + height)
                if lane >= lanesAllowed {
                    hidden += 1
                } else {
                    cluster.append(WidgetWeekBar(item: piece.item, top: start, height: height, lane: lane, lanes: 1))
                }
            }
            close()
            columns.append(WidgetWeekDay(day: dayStart, allDay: allDay[index], bars: bars, hidden: hidden))
        }
        return WidgetWeek(firstHour: top, lastHour: bottom, days: columns)
    }

    /// The hour of `date` in its day, with its minutes: 24 at the day's end.
    private static func hour(of date: Date, in dayStart: Date, end dayEnd: Date, calendar: Calendar) -> Double {
        if date >= dayEnd { return 24 }
        let parts = calendar.dateComponents([.hour, .minute, .second], from: date)
        return Double(parts.hour ?? 0) + Double(parts.minute ?? 0) / 60 + Double(parts.second ?? 0) / 3600
    }
}
