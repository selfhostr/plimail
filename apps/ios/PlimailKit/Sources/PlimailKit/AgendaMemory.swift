public import Foundation

// The events of the agenda the phone holds, month by month: what was read once stays, and each answer is merged into
// the rest instead of taking its place.

/// What the server answered for a span of time.
public struct AgendaAnswer: Sendable {
    public var events: [CalendarEvent]
    /// Too many for one answer: some are missing.
    public var truncated: Bool

    public init(events: [CalendarEvent], truncated: Bool = false) {
        self.events = events
        self.truncated = truncated
    }
}

/// Whole months, `end` excluded: what one request asks for.
public struct AgendaSpan: Sendable, Hashable {
    public let start: Date
    public let end: Date

    public init(start: Date, end: Date) {
        self.start = start
        self.end = end
    }
}

/// Pure, so the rules are tested on their own. Requests are numbered as they leave: an answer never undoes what a later
/// request, or a change made on the phone meanwhile, already said.
struct AgendaMemory: Sendable {
    struct Limits: Sendable {
        /// Months kept: the farthest from the one on screen go first.
        var months = 72
        /// Occurrences kept. Past it, only what is around the screen stays and nothing is read ahead any more.
        var events = 30_000
        /// How near the edge of what is known may come to the month on screen before more is asked for.
        var margin = 9
        /// The months of one request: the server refuses more than 400 days.
        var step = 12
    }

    /// When a month was read, and by which request.
    struct Reading: Sendable, Equatable {
        let end: Date
        var request: Int
        var at: Date
        /// Something changed since: shown as it is, and asked for again.
        var outdated = false

        func isGood(since limit: Date) -> Bool { !outdated && at >= limit }
    }

    private struct Known: Sendable {
        var event: CalendarEvent
        var request: Int
    }

    let calendar: Calendar
    let limits: Limits
    private(set) var months: [Date: Reading] = [:]
    /// Moves when the events do.
    private(set) var version = 0
    private(set) var crowded = false
    private var known: [String: Known] = [:]
    /// Events the person deleted: no answer brings them back.
    private var hidden: Set<String> = []
    private var requests = 0
    /// The answers of requests before this one are of no use: the server changed after they left.
    private var oldest = 0

    init(calendar: Calendar = .current, limits: Limits = Limits()) {
        self.calendar = calendar
        self.limits = limits
    }

    /// Without the ones being deleted.
    var events: [CalendarEvent] {
        known.values.map(\.event).filter { !hidden.contains($0.eventId) }
    }

    // MARK: Answers

    /// The number of a request about to leave.
    mutating func ask() -> Int {
        requests += 1
        return requests
    }

    /// Merges the answer of `request` for `span`, seen from the month of `focus`. False when it came too late to be of use.
    @discardableResult
    mutating func apply(
        _ events: [CalendarEvent], for span: AgendaSpan, request: Int, focus: Date, at now: Date = .now
    ) -> Bool {
        guard request > oldest else { return false }
        let later = months.filter { $0.value.request > request }
        let read = starts(from: span.start, to: span.end).filter { later[$0] == nil }
        let intervals = read.map { ($0, end(of: $0)) }
        var answered: [String: CalendarEvent] = [:]
        for event in events where intervals.contains(where: { event.touches($0.0, $0.1) }) {
            if let old = known[event.id], old.request > request { continue }
            // A later answer covers one of its months: it said whether the event is still there.
            if later.contains(where: { event.touches($0.key, $0.value.end) }) { continue }
            answered[event.id] = event
        }
        for (id, old) in known where old.request < request && answered[id] == nil {
            guard intervals.contains(where: { old.event.touches($0.0, $0.1) }) else { continue }
            // It reaches into a month a later answer covers.
            if later.contains(where: { old.event.touches($0.key, $0.value.end) }) { continue }
            known[id] = nil
            version += 1
        }
        for (id, event) in answered {
            if known[id]?.event != event { version += 1 }
            known[id] = Known(event: event, request: request)
        }
        for (start, end) in intervals { months[start] = Reading(end: end, request: request, at: now) }
        forget(around: focus)
        return true
    }

    // MARK: The phone's copy

    func events(in starts: [Date]) -> [CalendarEvent] {
        let intervals = starts.map { ($0, end(of: $0)) }
        return events.filter { event in intervals.contains { event.touches($0.0, $0.1) } }
    }

    /// Older than any answer.
    mutating func take(_ events: [CalendarEvent], months starts: [Date]) {
        for event in events { known[event.id] = Known(event: event, request: 0) }
        for start in starts { months[start] = Reading(end: end(of: start), request: 0, at: .distantPast, outdated: true) }
        version += 1
    }

    // MARK: The person's changes

    /// An event just saved, as the server will give it back.
    mutating func put(_ event: CalendarEvent) {
        known[event.id] = Known(event: event, request: ask())
        version += 1
    }

    mutating func change(eventId: String, _ change: (inout CalendarEvent) -> Void) {
        let request = ask()
        for (id, old) in known where old.event.eventId == eventId {
            var event = old.event
            change(&event)
            known[id] = Known(event: event, request: request)
        }
        version += 1
    }

    mutating func hide(eventId: String) {
        if hidden.insert(eventId).inserted { version += 1 }
    }

    mutating func restore(eventId: String) {
        if hidden.remove(eventId) != nil { version += 1 }
    }

    /// The events of calendars hidden or removed.
    mutating func drop(calendars gone: Set<String>) {
        guard !gone.isEmpty else { return }
        known = known.filter { !gone.contains($0.value.event.calendarId) }
        version += 1
    }

    /// Everything stays on screen, and is asked for again: something changed on the server.
    mutating func expire() {
        oldest = requests
        for start in months.keys { months[start]?.outdated = true }
    }

    // MARK: What to ask for

    /// The months of `span` not read yet, or read before `limit`, in requests of a year at most.
    func missing(in span: AgendaSpan, before limit: Date = .distantPast) -> [AgendaSpan] {
        var spans: [AgendaSpan] = []
        var run: [Date] = []
        for start in starts(from: span.start, to: span.end) {
            let good = months[start]?.isGood(since: limit) == true
            if good || run.count == limits.step { close(&run, into: &spans) }
            if !good { run.append(start) }
        }
        close(&run, into: &spans)
        return spans
    }

    /// What to read ahead of the scroll: the nearest months not known within `margin` of the one on screen, a year of them
    /// away from it; then the nearest ones out of date. `asked`: the months another request is already bringing.
    func ahead(of focus: Date, asked: Set<Date> = []) -> AgendaSpan? {
        guard !crowded else { return nil }
        let center = MonthLayout.start(of: focus, calendar: calendar)
        for distance in 0...limits.margin {
            for way in [-1, 1] {
                let first = month(center, distance * way)
                guard months[first] == nil, !asked.contains(first) else { continue }
                return run(from: first, way: way) { months[$0] == nil && !asked.contains($0) }
            }
        }
        let old = months.filter { $0.value.outdated && !asked.contains($0.key) }.keys
        guard let nearest = old.min(by: { distance($0, center) < distance($1, center) }) else { return nil }
        return run(from: nearest, way: nearest <= center ? -1 : 1) { old.contains($0) }
    }

    /// A whole year at once was too much for one answer: only what is on screen is read from here on.
    mutating func readNoMoreAhead() { crowded = true }

    /// The whole months that hold `start` to `end`.
    func whole(_ start: Date, _ end: Date) -> AgendaSpan {
        let first = MonthLayout.start(of: start, calendar: calendar)
        let last = MonthLayout.start(of: end, calendar: calendar)
        return AgendaSpan(start: first, end: last < end ? month(last, 1) : last)
    }

    func starts(from start: Date, to end: Date) -> [Date] {
        var list: [Date] = []
        var next = start
        while next < end {
            list.append(next)
            let following = month(next, 1)
            guard following > next else { break }
            next = following
        }
        return list
    }

    // MARK: Bounds

    private mutating func forget(around focus: Date) {
        if months.count > limits.months { keep(limits.months, around: focus) }
        // What is on screen always stays: a month before it and two after.
        while known.count > limits.events, months.count > 4 {
            crowded = true
            keep(max(months.count / 2, 4), around: focus)
        }
    }

    private mutating func keep(_ count: Int, around focus: Date) {
        let center = MonthLayout.start(of: focus, calendar: calendar)
        let near = months.sorted { distance($0.key, center) < distance($1.key, center) }.prefix(count)
        months = Dictionary(uniqueKeysWithValues: near.map { ($0.key, $0.value) })
        let intervals = months.map { ($0.key, $0.value.end) }
        known = known.filter { _, old in intervals.contains { old.event.touches($0.0, $0.1) } }
        version += 1
    }

    // MARK: Months

    private func month(_ start: Date, _ count: Int) -> Date {
        let day = calendar.date(byAdding: .month, value: count, to: start) ?? start
        return MonthLayout.start(of: day, calendar: calendar)
    }

    private func end(of start: Date) -> Date { month(start, 1) }

    /// From the middle of the view, which shows a month before `center` and two after.
    private func distance(_ start: Date, _ center: Date) -> TimeInterval {
        abs(start.timeIntervalSince(center) - 15 * 86_400)
    }

    private func run(from first: Date, way: Int, while wanted: (Date) -> Bool) -> AgendaSpan {
        var last = first
        for _ in 1..<limits.step {
            let next = month(last, way)
            guard wanted(next) else { break }
            last = next
        }
        return AgendaSpan(start: min(first, last), end: end(of: max(first, last)))
    }

    private func close(_ run: inout [Date], into spans: inout [AgendaSpan]) {
        if let first = run.first, let last = run.last { spans.append(AgendaSpan(start: first, end: end(of: last))) }
        run = []
    }
}

extension CalendarEvent {
    /// Whether any part of it falls between two instants, as `occurs(on:)` says for a day.
    fileprivate func touches(_ from: Date, _ to: Date) -> Bool {
        start < to && (end > from || (end <= start && start >= from))
    }
}
