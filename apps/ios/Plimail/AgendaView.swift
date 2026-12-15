import PlimailKit
import PlimailWidgetData
import SwiftUI

/// docs/design/mobile/Agenda.dc.html, drawn like Calendar on the iPhone: the month, "Aujourd'hui" and the calendars,
/// then the days on the hour grid (AgendaDayView, AgendaDayGrid), the months in one continuous scroll
/// (AgendaMonthScroll) or the years (AgendaYearView). A pinch moves between them, as on Calendar: closing the fingers
/// goes from the day to three days, the month and the year, opening them comes back, on the day or the month under
/// them. A tap on an event opens it; an invitation can be answered there.
struct AgendaView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    /// The first day of the grid, the first day of the list, the day the month view opens on.
    @State private var selected = Calendar.current.startOfDay(for: .now)
    /// The month at the top of the month view.
    @State private var visibleMonth = MonthLayout.start(of: .now)
    /// Bumped by "Aujourd'hui", for the views that scroll back to today.
    @State private var scrollRequest = 0
    @State private var events: [CalendarEvent] = []
    @State private var calendars: [CalendarInfo] = []
    @State private var loaded = false
    @State private var failed = false
    @State private var syncing = false
    @State private var answering: String?
    @State private var creating = false
    /// The time a tap on the grid chose for the new event.
    @State private var creatingAt: Date?
    @State private var detail: CalendarEvent?
    @State private var editing: CalendarEvent?
    @State private var managingCalendars = false
    @AppStorage("agendaMode") private var mode = AgendaMode.day
    /// The year view, one pinch out of the month view; `mode` stays `.month` under it.
    @State private var showsYear = false
    @State private var visibleYear = Calendar.current.component(.year, from: .now)
    /// The way and the centre of the last zoom: the view leaving shrinks or grows from there, the new one the reverse.
    @State private var zoomingOut = true
    @State private var zoomAnchor = UnitPoint.center
    /// A step between two views is under way: a second one waits for it.
    @State private var stepping = false
    /// Two fingers are on the content, or have just lifted: its taps are off and their actions ignored, so the fingers
    /// of a pinch that lift on a day, a month or an empty hour do not open it or start an event there.
    @State private var pinching = false
    @State private var pinchEnd: Task<Void, Never>?
    @State private var feedback = AgendaPinchFeedback()
    @State private var targets = AgendaZoomTargets()
    @Environment(ShellChrome.self) private var chrome: ShellChrome?
    @Environment(\.shellTabActive) private var tabActive

    /// The days the events are loaded for: around the grid's days, around the month on screen, or a month from the
    /// chosen day for the list.
    private var range: (start: Date, end: Date) {
        switch mode {
        case .day, .threeDays:
            return AgendaRange.days(around: selected)
        case .month:
            return AgendaRange.months(around: visibleMonth)
        case .list:
            return (selected, Calendar.current.date(byAdding: .day, value: 31, to: selected) ?? selected)
        }
    }

    private var canCreate: Bool { !calendars.allSatisfy(\.readOnly) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                // A view zooming in or out grows past the content for a moment: under the header, not over it.
                .background(Color.canvas)
                .zIndex(1)
            content
        }
        .onChange(of: mode) { chrome?.scrolledDown = false }
        .onChange(of: showsYear) { chrome?.scrolledDown = false }
        .background(Color.canvas.ignoresSafeArea())
        .overlay { if !loaded { ProgressView().tint(Color.ink2) } }
        .overlay(alignment: .top) {
            if loaded, failed, mode != .list {
                Text("Impossible de charger l'agenda.")
                    .plimailFont(13, weight: .medium)
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Color.surfaceRaised, in: Capsule())
                    .overlay(Capsule().stroke(Color.line, lineWidth: 1))
                    .padding(.top, 150)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            FloatingButton(symbol: "plus", title: String(localized: "Nouvel événement"), label: String(localized: "Nouvel événement")) {
                creatingAt = nil
                creating = true
            }
            .disabled(!canCreate)
            .accessibilityIdentifier("newEventButton")
        }
        .onAppear { if mode == .list { mode = .day } }
        .task(id: LoadKey(start: range.start, end: range.end)) { await load() }
        .sheet(item: $detail) { event in
            EventDetailSheet(
                event: event, color: color(of: event), canEdit: !event.readOnly,
                edit: {
                    detail = nil
                    editing = event
                },
                delete: {
                    detail = nil
                    remove(event)
                },
                answer: { answer in
                    detail = nil
                    Task { await reply(event, answer) }
                })
        }
        .sheet(item: $editing) { event in
            NewEventSheet(calendars: calendars.filter { !$0.readOnly }, day: event.start, editing: event) {
                Task { await load() }
            }
        }
        .sheet(isPresented: $managingCalendars, onDismiss: { Task { await load() } }) {
            AgendaCalendarsSheet()
        }
        .sheet(isPresented: $creating) {
            NewEventSheet(calendars: calendars.filter { !$0.readOnly }, day: creatingAt ?? selected, start: creatingAt) {
                Task { await load() }
            }
        }
    }

    /// "Décembre", with the year when it is not this one: the chosen day's month, or the one on screen in the month view.
    private var title: String {
        if showsYear { return String(visibleYear) }
        let month = mode == .month ? visibleMonth : selected
        let thisYear = Calendar.current.isDate(month, equalTo: .now, toGranularity: .year)
        return (thisYear
            ? month.formatted(.dateTime.month(.wide))
            : month.formatted(.dateTime.month(.wide).year())).capitalizedFirst
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            titleRow
            if !showsYear {
                switch mode {
                case .month: weekdayLetters
                case .threeDays: threeDayHeads
                case .day: AgendaWeekStrip(day: $selected)
                case .list: EmptyView()
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, mode == .month && !showsYear ? 4 : 8)
    }

    private var titleRow: some View {
        HStack(spacing: 4) {
            Text(title)
                .plimailFont(22, weight: .semibold)
                .foregroundStyle(Color.ink)
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("agendaTitle")
            Spacer(minLength: 8)
            Button("Aujourd'hui") {
                selected = Calendar.current.startOfDay(for: .now)
                visibleMonth = MonthLayout.start(of: .now)
                scrollRequest += 1
            }
            .plimailFont(13, weight: .medium)
            .foregroundStyle(Color.ink)
            .padding(.horizontal, 12)
            .frame(height: 32)
            .overlay(Capsule().stroke(Color.lineStrong, lineWidth: 1))
            .accessibilityIdentifier("todayButton")
            IconButton(symbol: "calendar", label: String(localized: "Agendas"), size: 20) {
                managingCalendars = true
            }
            // The glyph sits 14 pt from the edge, as on the mail screens.
            .padding(.trailing, -12)
            .accessibilityIdentifier("agendaCalendarsButton")
        }
        .frame(height: 44)
    }

    /// "mar. 15" over each of the three columns of the grid, today on a disc.
    private var threeDayHeads: some View {
        let calendar = Calendar.current
        let first = calendar.startOfDay(for: selected)
        return HStack(spacing: 0) {
            Color.clear.frame(width: 52)
            ForEach(0..<3, id: \.self) { offset in
                let day = calendar.date(byAdding: .day, value: offset, to: first) ?? first
                let today = calendar.isDateInToday(day)
                HStack(spacing: 6) {
                    Text(day.formatted(.dateTime.weekday(.abbreviated)))
                        .plimailFont(13)
                        .foregroundStyle(Color.ink2)
                    Text(day.formatted(.dateTime.day()))
                        .plimailFont(17, weight: .semibold, digits: true)
                        .foregroundStyle(today ? Color.canvas : Color.ink)
                        .frame(minWidth: 30, minHeight: 30)
                        .background(today ? Color.agendaToday : Color.clear, in: Circle())
                }
                .frame(maxWidth: .infinity)
            }
        }
        .frame(height: 36)
        .padding(.horizontal, -16)
        .accessibilityHidden(true)
    }

    /// L M M J V S D over the columns of the month view.
    private var weekdayLetters: some View {
        HStack(spacing: 0) {
            ForEach(Array(Week.days(around: .now).enumerated()), id: \.offset) { _, day in
                Text(day.formatted(.dateTime.weekday(.narrow)))
                    .plimailFont(12, weight: .medium)
                    .foregroundStyle(Color.ink2)
                    .frame(maxWidth: .infinity)
            }
        }
        .frame(height: 20)
        // The month view runs edge to edge: the letters sit over its columns.
        .padding(.horizontal, -16)
        .accessibilityHidden(true)
    }

    /// Every event of the next weeks, by day, from the chosen day.
    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(listDays, id: \.self) { day in
                    dayHeading(day)
                    ForEach(events.filter { $0.occurs(on: day) }) { event in card(event) }
                }
                if loaded, listDays.isEmpty {
                    Text(failed ? "Impossible de charger l'agenda." : "Aucun événement à venir.")
                        .plimailFont(15)
                        .foregroundStyle(Color.ink2)
                        .padding(.top, 24)
                        .frame(maxWidth: .infinity)
                }
                Color.clear.frame(height: 72)
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
        }
        .refreshable { await sync() }
    }

    private func dayHeading(_ day: Date) -> some View {
        Text(day.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst)
            .plimailFont(13, weight: .medium)
            .foregroundStyle(Color.ink2)
            .padding(.top, 6)
            .accessibilityAddTraits(.isHeader)
    }

    private func card(_ event: CalendarEvent) -> some View {
        EventCard(event: event, color: color(of: event), answering: answering == event.id) { answer in
            Task { await reply(event, answer) }
        }
        .contentShape(RoundedRectangle(cornerRadius: 14))
        .onTapGesture { detail = event }
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("event-\(event.id)")
    }

    /// The days of the list: the ones that have an event, from the chosen day.
    private var listDays: [Date] {
        let calendar = Calendar.current
        let first = calendar.startOfDay(for: selected)
        return (0..<31).compactMap { calendar.date(byAdding: .day, value: $0, to: first) }
            .filter { day in events.contains { $0.occurs(on: day) } }
    }

    // MARK: Zooming

    /// What the content area shows: the year view sits over the month (`mode` stays `.month` under it).
    private enum Screen: Hashable {
        case year, month, threeDays, day, list
    }

    private var screen: Screen {
        if showsYear { return .year }
        switch mode {
        case .month: return .month
        case .threeDays: return .threeDays
        case .day: return .day
        case .list: return .list
        }
    }

    /// The view on screen, under the pinch: Jour, 3 jours, Mois and Année are one chain, a pinch moves one step
    /// along it, closing the fingers towards the year, opening them towards the day.
    private var content: some View {
        ZStack {
            screenView
                .id(screen)
                .transition(zoomTransition)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .coordinateSpace(.named(AgendaZoomTargets.space))
        .modifier(AgendaPinchFeedbackEffect(feedback: feedback))
        .allowsHitTesting(!pinching)
        .background {
            AgendaPinchCatcher(
                enabled: tabActive && mode != .list,
                began: {
                    pinchEnd?.cancel()
                    if !pinching { pinching = true }
                },
                changed: { scale, unit in
                    guard !stepping else { return }
                    feedback.anchor = unit
                    // The content follows the fingers a little, so the pinch is felt before the step.
                    feedback.scale = min(max(1 + (scale - 1) * 0.25, 0.95), 1.05)
                },
                stepped: { out, point, unit in zoom(out: out, at: point, unit: unit) },
                ended: { stepped in
                    if !stepped { withAnimation(.snappy(duration: 0.25)) { feedback.scale = 1 } }
                    pinchEnd?.cancel()
                    pinchEnd = Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(300))
                        guard !Task.isCancelled else { return }
                        pinching = false
                    }
                })
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { targets.size = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: Text("Dézoomer")) { zoom(out: true, at: nil, unit: .center) }
        .accessibilityAction(named: Text("Zoomer")) { zoom(out: false, at: nil, unit: .center) }
    }

    @ViewBuilder private var screenView: some View {
        switch screen {
        case .year:
            AgendaYearView(year: $visibleYear, scrollRequest: scrollRequest, targets: targets) { month in
                guard !pinching else { return }
                let anchor = targets.months[month].map { targets.unit(CGPoint(x: $0.midX, y: $0.midY)) } ?? .center
                step(out: false, anchor: anchor) { openMonth(month) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaYear")
        case .month:
            AgendaMonthScroll(
                events: events, anchor: selected, scrollRequest: scrollRequest, visibleMonth: $visibleMonth,
                targets: targets, tint: tint(of:),
                open: { day in
                    guard !pinching else { return }
                    step(out: false, anchor: anchor(of: day)) {
                        selected = Calendar.current.startOfDay(for: day)
                        mode = .day
                    }
                })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaMonth")
        case .threeDays:
            AgendaDayGrid(
                events: events, firstDay: $selected, scrollRequest: scrollRequest, canCreate: canCreate,
                tint: tint(of:), open: { if !pinching { detail = $0 } },
                create: { start in
                    guard !pinching else { return }
                    creatingAt = start
                    creating = true
                })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaThreeDays")
        case .day:
            AgendaDayView(
                events: events, day: $selected, scrollRequest: scrollRequest, canCreate: canCreate,
                tint: tint(of:), open: { if !pinching { detail = $0 } },
                create: { start in
                    guard !pinching else { return }
                    creatingAt = start
                    creating = true
                },
                refresh: { await sync() })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaDay")
        case .list:
            list
        }
    }

    /// Zooming out, the view on screen shrinks into its place in the wider one, which settles from a little closer;
    /// zooming in, the reverse. Both around the fingers, or the day or the month that was tapped.
    private var zoomTransition: AnyTransition {
        let shrink = AnyTransition.scale(scale: 0.5, anchor: zoomAnchor).combined(with: .opacity)
        let grow = AnyTransition.scale(scale: 1.6, anchor: zoomAnchor).combined(with: .opacity)
        return zoomingOut
            ? .asymmetric(insertion: grow, removal: shrink)
            : .asymmetric(insertion: shrink, removal: grow)
    }

    /// One step along Année, Mois, 3 jours, Jour, on the day or the month under `point` when there is one.
    private func zoom(out: Bool, at point: CGPoint?, unit: UnitPoint) {
        guard mode != .list, !stepping else { return }
        let calendar = Calendar.current
        let change: (() -> Void)?
        if out {
            switch screen {
            case .day: change = { mode = .threeDays }
            case .threeDays:
                change = {
                    // The month the grid is on.
                    visibleMonth = MonthLayout.start(of: selected)
                    mode = .month
                }
            case .month:
                change = {
                    visibleYear = calendar.component(.year, from: visibleMonth)
                    showsYear = true
                }
            case .year, .list: change = nil
            }
        } else {
            switch screen {
            case .year:
                let month = point.flatMap(targets.month(at:)) ?? defaultMonth(of: visibleYear)
                change = { openMonth(month) }
            case .month:
                let day = point.flatMap(monthDay(at:)) ?? defaultDay(in: visibleMonth)
                change = {
                    selected = day
                    mode = .threeDays
                }
            case .threeDays:
                let day = point.flatMap(gridDay(at:)) ?? selected
                change = {
                    selected = day
                    mode = .day
                }
            case .day, .list: change = nil
            }
        }
        guard let change else {
            // The end of the chain: the content gives a little and comes back.
            withAnimation(.snappy(duration: 0.25)) { feedback.scale = 1 }
            return
        }
        step(out: out, anchor: unit, change)
    }

    /// Changes the view with the zoom transition: the way and the anchor are set first, so the view that leaves is
    /// drawn with them before it goes, then the change runs in the next frame, animated.
    private func step(out: Bool, anchor: UnitPoint, _ change: @escaping () -> Void) {
        guard !stepping else { return }
        stepping = true
        zoomingOut = out
        zoomAnchor = anchor
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(20))
            withAnimation(.snappy(duration: 0.38)) {
                change()
                feedback.scale = 1
            }
            try? await Task.sleep(for: .milliseconds(380))
            stepping = false
        }
    }

    /// The month view on `month`: today when it is this month, its first day otherwise.
    private func openMonth(_ month: Date) {
        let calendar = Calendar.current
        let start = MonthLayout.start(of: month)
        selected = calendar.isDate(.now, equalTo: start, toGranularity: .month) ? calendar.startOfDay(for: .now) : start
        visibleMonth = start
        mode = .month
        showsYear = false
    }

    /// The month a pinch on the year's title or between the months opens: this one in this year, January otherwise.
    private func defaultMonth(of year: Int) -> Date {
        let calendar = Calendar.current
        let thisYear = calendar.component(.year, from: .now) == year
        let month = thisYear ? calendar.component(.month, from: .now) : 1
        return calendar.date(from: DateComponents(year: year, month: month, day: 1)) ?? visibleMonth
    }

    /// The chosen day when it is in the month on screen, else today when it is, else the month's first day.
    private func defaultDay(in month: Date) -> Date {
        let calendar = Calendar.current
        if calendar.isDate(selected, equalTo: month, toGranularity: .month) { return selected }
        return calendar.isDate(.now, equalTo: month, toGranularity: .month) ? calendar.startOfDay(for: .now) : month
    }

    /// The day of the month view under `point`.
    private func monthDay(at point: CGPoint) -> Date? {
        guard let (monday, frame) = targets.week(at: point), frame.width > 0 else { return nil }
        let column = min(max(Int((point.x - frame.minX) / (frame.width / 7)), 0), 6)
        return Calendar.current.date(byAdding: .day, value: column, to: monday)
    }

    /// The day of the 3-day grid's column under `point`; the hours on the left count as the first column.
    private func gridDay(at point: CGPoint) -> Date? {
        let width = (targets.size.width - AgendaDayGrid.timeWidth) / CGFloat(AgendaDayGrid.visibleDays)
        guard width > 0 else { return nil }
        let index = min(max(Int((point.x - AgendaDayGrid.timeWidth) / width), 0), AgendaDayGrid.visibleDays - 1)
        return Calendar.current.date(byAdding: .day, value: index, to: Calendar.current.startOfDay(for: selected))
    }

    /// The centre of `day`'s cell in the month view, in the content's unit square.
    private func anchor(of day: Date) -> UnitPoint {
        let calendar = Calendar.current
        guard let monday = Week.days(around: day, calendar: calendar).first,
            let frame = targets.weeks[calendar.startOfDay(for: monday)]
        else { return .center }
        let column = calendar.dateComponents([.day], from: calendar.startOfDay(for: monday), to: calendar.startOfDay(for: day)).day ?? 0
        let x = frame.minX + (CGFloat(column) + 0.5) * frame.width / 7
        return targets.unit(CGPoint(x: x, y: frame.midY))
    }

    private func calendarColor(of event: CalendarEvent) -> String? {
        calendars.first { $0.id == event.calendarId }?.color
    }

    private func color(of event: CalendarEvent) -> Color {
        calendarColor(of: event).flatMap { Color(accountHex: $0) } ?? Color.info
    }

    private func tint(of event: CalendarEvent) -> EventTint {
        EventTint(hex: calendarColor(of: event))
    }

    // MARK: Actions

    private func load() async {
        let store = self.store
        let model = self.model
        if let sample = store.sample {
            calendars = sample.calendars
            events = sample.events
            loaded = true
            return
        }
        let (start, end) = range
        do {
            async let list = store.client.calendars()
            async let occurrences = store.client.events(from: start, to: end)
            let (loadedCalendars, loadedEvents) = try await (list, occurrences)
            calendars = loadedCalendars
            events = loadedEvents
            failed = false
        } catch {
            guard model.failure(error) != nil else { return }
            failed = true
        }
        loaded = true
    }

    private func sync() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else { return }
        syncing = true
        defer { syncing = false }
        do {
            try await store.client.syncCalendars()
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
        await load()
    }

    /// Takes the event off the screen and deletes it on the server once the "Annuler" toast has gone.
    private func remove(_ event: CalendarEvent) {
        let store = self.store
        let model = self.model
        let id = event.eventId
        let before = events
        events.removeAll { $0.eventId == id }
        store.show(
            String(localized: "Événement supprimé"),
            undo: { events = before },
            commit: {
                guard store.sample == nil else { return }
                do {
                    try await store.client.deleteEvent(eventId: id)
                } catch {
                    events = before
                    if let message = model.failure(error) { store.show(message, isError: true) }
                }
            })
    }

    private func reply(_ event: CalendarEvent, _ answer: CalendarEvent.Answer) async {
        let store = self.store
        let model = self.model
        answering = event.id
        defer { answering = nil }
        do {
            if store.sample == nil { try await store.client.answer(eventId: event.eventId, answer) }
            // Every occurrence of the event has the same answer.
            for index in events.indices where events[index].eventId == event.eventId {
                events[index].awaitsAnswer = false
            }
            let text: String =
                switch answer {
                case .accepted: String(localized: "Invitation acceptée")
                case .tentative: String(localized: "Réponse envoyée : peut-être")
                case .declined: String(localized: "Invitation refusée")
                }
            store.show(text)
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }
}

/// The views of the agenda, reached by pinching: `day` is one day over the whole width, `threeDays` the hour grid
/// over three days. `list` is no longer reachable; a stored one opens the day.
enum AgendaMode: String {
    case month, threeDays, day, list
}

/// What the events on screen were loaded for: reloading when the range changes, not when the day does within it.
private struct LoadKey: Hashable {
    let start: Date
    let end: Date
}

private struct EventCard: View {
    @Environment(\.timeFormat) private var timeFormat
    let event: CalendarEvent
    let color: Color
    let answering: Bool
    let answer: (CalendarEvent.Answer) -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 4)
            VStack(alignment: .leading, spacing: 3) {
                Text(event.summary.isEmpty ? String(localized: "(sans titre)") : event.summary)
                    .plimailFont(15, weight: .medium)
                    .foregroundStyle(Color.ink)
                    .lineLimit(2)
                    .truncationMode(.tail)
                Text(event.timeLabel(format: timeFormat))
                    .plimailFont(13)
                    .foregroundStyle(Color.ink2)
                    .lineLimit(1)
                if event.awaitsAnswer {
                    HStack(spacing: 8) {
                        AnswerButton(title: String(localized: "Accepter"), filled: true, tint: .onPrimary) { answer(.accepted) }
                        AnswerButton(title: String(localized: "Peut-être"), filled: false, tint: .ink) { answer(.tentative) }
                        AnswerButton(title: String(localized: "Refuser"), filled: false, tint: .warningInk) { answer(.declined) }
                        if answering { ProgressView().controlSize(.small) }
                    }
                    .disabled(answering)
                    .padding(.top, 8)
                }
            }
            Spacer(minLength: 0)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(12)
        .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.line, lineWidth: 1))
        .accessibilityElement(children: .contain)
    }
}

private struct AnswerButton: View {
    let title: String
    let filled: Bool
    let tint: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .plimailFont(13, weight: .medium)
                .foregroundStyle(tint)
                .padding(.horizontal, 12)
                .frame(minHeight: 32)
                .background(filled ? Color.primaryFill : Color.clear, in: RoundedRectangle(cornerRadius: 8))
                .overlay {
                    if !filled { RoundedRectangle(cornerRadius: 8).stroke(Color.lineStrong, lineWidth: 1) }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// "Nouvel événement": a title, a calendar, all day or the times, a place.
private struct NewEventSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let calendars: [CalendarInfo]
    let editing: CalendarEvent?
    let created: () -> Void
    @State private var summary: String
    @State private var calendarId: String
    @State private var allDay: Bool
    @State private var start: Date
    @State private var end: Date
    @State private var location: String
    @State private var saving = false
    @State private var failure: String?

    /// `start`: the time a tap on the grid chose; else the next full hour of `day`.
    init(
        calendars: [CalendarInfo], day: Date, start: Date? = nil, editing: CalendarEvent? = nil,
        created: @escaping () -> Void
    ) {
        self.calendars = calendars
        self.editing = editing
        self.created = created
        _summary = State(initialValue: editing?.summary ?? "")
        _location = State(initialValue: editing?.location ?? "")
        _allDay = State(initialValue: editing?.allDay ?? false)
        _calendarId = State(initialValue: editing?.calendarId ?? calendars.first?.id ?? "")
        if let editing {
            // An all-day event ends at the next midnight: the form shows its last day.
            let last = editing.allDay
                ? (Calendar.current.date(byAdding: .day, value: -1, to: editing.end) ?? editing.end) : editing.end
            _start = State(initialValue: editing.start)
            _end = State(initialValue: max(last, editing.start))
            return
        }
        if let start {
            _start = State(initialValue: start)
            _end = State(initialValue: start.addingTimeInterval(3600))
            return
        }
        // The next full hour of the chosen day.
        let calendar = Calendar.current
        let hour = calendar.isDateInToday(day) ? calendar.component(.hour, from: .now) + 1 : 9
        let begin = calendar.date(bySettingHour: min(hour, 23), minute: 0, second: 0, of: day) ?? day
        _start = State(initialValue: begin)
        _end = State(initialValue: begin.addingTimeInterval(3600))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Titre", text: $summary)
                        .accessibilityIdentifier("eventTitleField")
                    TextField("Lieu", text: $location)
                }
                Section {
                    Picker("Calendrier", selection: $calendarId) {
                        ForEach(calendars) { calendar in
                            Text(calendar.name).tag(calendar.id)
                        }
                    }
                    Toggle("Toute la journée", isOn: $allDay)
                    DatePicker("Début", selection: $start, displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
                    DatePicker(
                        "Fin", selection: $end, in: start...,
                        displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
                }
                if let failure {
                    Section { ErrorText(message: failure) }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color.canvas)
            .navigationTitle(editing == nil ? "Nouvel événement" : "Modifier l'événement")
            .navigationBarTitleDisplayMode(.inline)
            .onChange(of: start) { previous, next in
                // Moving the start keeps the length.
                end = end.addingTimeInterval(next.timeIntervalSince(previous))
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(editing == nil ? "Ajouter" : "Enregistrer") { Task { await save() } }
                        .disabled(saving || summary.trimmingCharacters(in: .whitespaces).isEmpty || calendarId.isEmpty)
                        .accessibilityIdentifier("saveEventButton")
                }
            }
        }
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
    }

    private func save() async {
        let store = self.store
        let model = self.model
        saving = true
        defer { saving = false }
        let event = NewEvent(
            calendarId: calendarId, summary: summary.trimmingCharacters(in: .whitespaces), location: location,
            allDay: allDay, start: start, end: end)
        do {
            if store.sample == nil {
                if let editing { try await store.client.update(eventId: editing.eventId, event) } else {
                    try await store.client.create(event)
                }
            }
            created()
            store.show(editing == nil ? String(localized: "Événement ajouté") : String(localized: "Événement modifié"))
            dismiss()
        } catch {
            failure = model.failure(error)
        }
    }
}

/// An event: when and where, the answer to an invitation not answered yet, "Modifier" and "Supprimer".
private struct EventDetailSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.timeFormat) private var timeFormat
    let event: CalendarEvent
    let color: Color
    let canEdit: Bool
    let edit: () -> Void
    let delete: () -> Void
    let answer: (CalendarEvent.Answer) -> Void
    @State private var confirming = false

    var body: some View {
        // Scrolls, and opens to full height, when a long title or a large text size outgrows the 300 pt.
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(alignment: .top, spacing: 12) {
                    RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 4)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(event.summary.isEmpty ? String(localized: "(sans titre)") : event.summary)
                            .plimailFont(20, weight: .semibold).foregroundStyle(Color.ink)
                        Text(event.start.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst)
                            .plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1)
                        Text(event.timeLabel(format: timeFormat)).plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .fixedSize(horizontal: false, vertical: true)
                if event.awaitsAnswer {
                    HStack(spacing: 8) {
                        AnswerButton(title: String(localized: "Accepter"), filled: true, tint: .onPrimary) { answer(.accepted) }
                        AnswerButton(title: String(localized: "Peut-être"), filled: false, tint: .ink) { answer(.tentative) }
                        AnswerButton(title: String(localized: "Refuser"), filled: false, tint: .warningInk) { answer(.declined) }
                    }
                }
                if canEdit {
                    Button(action: edit) {
                        Text("Modifier").plimailFont(16, weight: .semibold).foregroundStyle(Color.onPrimary)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(Color.primaryFill, in: RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("editEventButton")
                    Button { confirming = true } label: {
                        Text("Supprimer").plimailFont(16, weight: .medium).foregroundStyle(Color.warningInk)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("deleteEventButton")
                } else {
                    Text("Cet agenda est en lecture seule.").plimailFont(14).foregroundStyle(Color.ink2)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Color.canvas)
        .presentationDetents([.height(event.awaitsAnswer ? 360 : 300), .large])
        .presentationBackground(Color.canvas)
        .confirmationDialog("Supprimer cet événement ?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Supprimer", role: .destructive, action: delete)
        }
    }
}

#Preview("Agenda") {
    AgendaView().previewEnvironment()
}

#Preview("Nouvel événement") {
    NewEventSheet(calendars: SampleData.preview.calendars, day: .now) {}
        .previewEnvironment()
}
