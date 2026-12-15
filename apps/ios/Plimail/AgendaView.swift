import PlimailKit
import PlimailWidgetData
import SwiftUI

/// docs/design/mobile/Agenda.dc.html, drawn like Calendar on the iPhone: the month, "Aujourd'hui" and sync, a
/// picker for the view, then the days on the hour grid (AgendaDayGrid), the months in one continuous scroll
/// (AgendaMonthScroll) or every event of the next weeks, by day, with the answer to an invitation (Accepter,
/// Peut-être, Refuser). A tap on an event opens it; an invitation can be answered there too.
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
    /// True from the moment a pinch has stepped until the fingers lift: one step per gesture.
    @State private var pinched = false
    @Environment(ShellChrome.self) private var chrome: ShellChrome?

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
            Group {
            if showsYear {
                AgendaYearView(year: $visibleYear, scrollRequest: scrollRequest) { month in
                    selected = month
                    visibleMonth = MonthLayout.start(of: month)
                    withAnimation(.snappy(duration: 0.3)) { showsYear = false }
                }
                .transition(.opacity)
            } else {
            switch mode {
            case .day:
                AgendaDayView(
                    events: events, day: $selected, scrollRequest: scrollRequest, canCreate: canCreate,
                    tint: tint(of:), open: { detail = $0 },
                    create: { start in
                        creatingAt = start
                        creating = true
                    },
                    refresh: { await sync() })
            case .threeDays:
                AgendaDayGrid(
                    events: events, firstDay: $selected, scrollRequest: scrollRequest, canCreate: canCreate,
                    tint: tint(of:), open: { detail = $0 },
                    create: { start in
                        creatingAt = start
                        creating = true
                    })
            case .month:
                AgendaMonthScroll(
                    events: events, anchor: selected, scrollRequest: scrollRequest, visibleMonth: $visibleMonth,
                    tint: tint(of:),
                    open: { day in
                        selected = Calendar.current.startOfDay(for: day)
                        mode = .day
                    })
            case .list:
                list
            }
            }
            }
            .simultaneousGesture(pinch)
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
                AgendaModePicker(mode: $mode)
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

    // MARK: Pinching

    /// One step of the chain Jour, 3 jours, Mois, Année per gesture: pinching in goes towards the day.
    private var pinch: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                guard !pinched else { return }
                if value.magnification < 0.8 {
                    pinched = true
                    zoom(out: true)
                } else if value.magnification > 1.25 {
                    pinched = true
                    zoom(out: false)
                }
            }
            .onEnded { _ in pinched = false }
    }

    private func zoom(out: Bool) {
        guard mode != .list else { return }
        let calendar = Calendar.current
        withAnimation(.snappy(duration: 0.3)) {
            if out {
                switch (showsYear, mode) {
                case (true, _): break
                case (false, .day): mode = .threeDays
                case (false, .threeDays):
                    // The month the grid is on.
                    visibleMonth = MonthLayout.start(of: selected)
                    mode = .month
                case (false, .month):
                    visibleYear = calendar.component(.year, from: visibleMonth)
                    showsYear = true
                case (false, .list): break
                }
            } else {
                switch (showsYear, mode) {
                case (true, _):
                    let thisYear = calendar.component(.year, from: .now) == visibleYear
                    let month = thisYear ? calendar.component(.month, from: .now) : 1
                    let start = calendar.date(from: DateComponents(year: visibleYear, month: month, day: 1)) ?? visibleMonth
                    selected = thisYear ? calendar.startOfDay(for: .now) : start
                    visibleMonth = start
                    showsYear = false
                case (false, .month):
                    // The chosen day, or the first one of the month on screen when it is not in it.
                    if !calendar.isDate(selected, equalTo: visibleMonth, toGranularity: .month) {
                        selected = calendar.isDate(.now, equalTo: visibleMonth, toGranularity: .month)
                            ? calendar.startOfDay(for: .now) : visibleMonth
                    }
                    mode = .threeDays
                case (false, .threeDays): mode = .day
                case (false, .day), (false, .list): break
                }
            }
        }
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

/// The views of the agenda. `day` is one day over the whole width, `threeDays` the hour grid over three days. `list` is no longer in the picker.
enum AgendaMode: String, CaseIterable, Identifiable {
    case month, threeDays, day, list

    var id: String { rawValue }

    var title: String {
        switch self {
        case .month: String(localized: "Mois")
        case .day: String(localized: "Jour")
        case .threeDays: String(localized: "3 jours")
        case .list: String(localized: "Liste")
        }
    }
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
