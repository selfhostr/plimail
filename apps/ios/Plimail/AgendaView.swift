import PlimailKit
import SwiftUI

/// docs/design/mobile/Agenda.dc.html: the month, "Aujourd'hui" and sync, a picker for the view (Mois, Semaine,
/// Liste, as on the web), the week or the month grid (swipe for the next or the previous one) with a dot under
/// the days that have events, the chosen day's events in the colour of their calendar (or every event of the
/// next weeks, by day, in the list), and the answer to an invitation (Accepter, Peut-être, Refuser).
struct AgendaView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var selected = Calendar.current.startOfDay(for: .now)
    @State private var events: [CalendarEvent] = []
    @State private var calendars: [CalendarInfo] = []
    @State private var loaded = false
    @State private var failed = false
    @State private var syncing = false
    @State private var answering: String?
    @State private var creating = false
    @State private var detail: CalendarEvent?
    @State private var editing: CalendarEvent?
    @AppStorage("agendaMode") private var mode = AgendaMode.week

    private var week: [Date] { Week.days(around: selected) }

    /// The days the events are loaded for: the week, the 6 weeks of the month grid, or a month from the chosen day.
    private var range: (start: Date, end: Date) {
        let calendar = Calendar.current
        switch mode {
        case .week:
            let start = week.first ?? selected
            return (start, calendar.date(byAdding: .day, value: 7, to: start) ?? start)
        case .month:
            let start = monthGrid.first ?? selected
            return (start, calendar.date(byAdding: .day, value: monthGrid.count, to: start) ?? start)
        case .list:
            return (selected, calendar.date(byAdding: .day, value: 31, to: selected) ?? selected)
        }
    }

    /// Whole weeks (Monday first) covering the chosen day's month.
    private var monthGrid: [Date] {
        let calendar = Calendar.current
        guard let month = calendar.dateInterval(of: .month, for: selected),
            let first = Week.days(around: month.start).first,
            let lastDay = calendar.date(byAdding: .day, value: -1, to: month.end),
            let last = Week.days(around: lastDay).last
        else { return week }
        let count = (calendar.dateComponents([.day], from: first, to: last).day ?? 6) + 1
        return (0..<count).compactMap { calendar.date(byAdding: .day, value: $0, to: first) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if mode == .list {
                        ForEach(listDays, id: \.self) { day in
                            dayHeading(day)
                            ForEach(events.filter { $0.occurs(on: day) }) { event in card(event) }
                        }
                    } else {
                        dayHeading(selected)
                        ForEach(dayEvents) { event in card(event) }
                    }
                    if loaded, mode == .list ? listDays.isEmpty : dayEvents.isEmpty {
                        Text(
                            failed
                                ? "Impossible de charger l'agenda."
                                : mode == .list ? "Aucun événement à venir." : "Aucun événement ce jour.")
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
            .overlay { if !loaded { ProgressView().tint(Color.ink2) } }
        }
        .background(Color.canvas.ignoresSafeArea())
        .overlay(alignment: .bottomTrailing) {
            FloatingButton(symbol: "plus", title: nil, label: String(localized: "Nouvel événement")) { creating = true }
                .disabled(calendars.allSatisfy(\.readOnly))
                .accessibilityIdentifier("newEventButton")
        }
        .task(id: LoadKey(start: range.start, end: range.end)) { await load() }
        .sheet(item: $detail) { event in
            EventDetailSheet(event: event, color: color(of: event), canEdit: !event.readOnly) {
                detail = nil
                editing = event
            } delete: {
                detail = nil
                remove(event)
            }
        }
        .sheet(item: $editing) { event in
            NewEventSheet(calendars: calendars.filter { !$0.readOnly }, day: event.start, editing: event) {
                Task { await load() }
            }
        }
        .sheet(isPresented: $creating) {
            NewEventSheet(calendars: calendars.filter { !$0.readOnly }, day: selected) {
                Task { await load() }
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                ScreenTitle(text: selected.formatted(.dateTime.month(.wide)).capitalizedFirst, identifier: "agendaTitle")
                Spacer()
                Button("Aujourd'hui") { selected = Calendar.current.startOfDay(for: .now) }
                    .plimailFont(14, weight: .medium)
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 36)
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.lineStrong, lineWidth: 1))
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("todayButton")
                IconButton(symbol: "arrow.triangle.2.circlepath", label: String(localized: "Synchroniser"), size: 18, color: .ink2) {
                    Task { await sync() }
                }
                .disabled(syncing)
                .padding(.trailing, -10)
            }
            Picker("Vue", selection: $mode) {
                ForEach(AgendaMode.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("agendaModePicker")
            switch mode {
            case .week: weekStrip
            case .month: monthStrip
            case .list: EmptyView()
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
    }

    private var weekStrip: some View {
        HStack(spacing: 0) {
            ForEach(week, id: \.self) { day in
                let isSelected = Calendar.current.isDate(day, inSameDayAs: selected)
                let hasEvents = events.contains { $0.occurs(on: day) }
                Button { selected = day } label: {
                    VStack(spacing: 6) {
                        Text(day.formatted(.dateTime.weekday(.narrow)))
                            .plimailFont(12)
                            .foregroundStyle(Color.ink2)
                        Text(day.formatted(.dateTime.day()))
                            .plimailFont(16, weight: .medium)
                            .foregroundStyle(isSelected ? Color.onPrimary : Color.ink)
                            .frame(width: 36, height: 36)
                            .background(isSelected ? Color.primaryFill : Color.clear, in: Circle())
                        Circle()
                            .fill(hasEvents ? (isSelected ? Color.info : Color.connector) : Color.clear)
                            .frame(width: 4, height: 4)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(day.formatted(.dateTime.weekday(.wide).day().month(.wide)))
                .accessibilityValue(hasEvents ? String(localized: "Des événements") : "")
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
        .gesture(
            DragGesture(minimumDistance: 30).onEnded { drag in
                guard abs(drag.translation.width) > abs(drag.translation.height) else { return }
                moveWeek(drag.translation.width < 0 ? 1 : -1)
            }
        )
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: Text("Semaine suivante")) { moveWeek(1) }
        .accessibilityAction(named: Text("Semaine précédente")) { moveWeek(-1) }
    }

    /// The month grid: weekday letters, then the weeks; a dot under the days that have events. Swipe for another month.
    private var monthStrip: some View {
        let calendar = Calendar.current
        let days = monthGrid
        return VStack(spacing: 2) {
            HStack(spacing: 0) {
                ForEach(Week.days(around: selected), id: \.self) { day in
                    Text(day.formatted(.dateTime.weekday(.narrow)))
                        .plimailFont(12)
                        .foregroundStyle(Color.ink2)
                        .frame(maxWidth: .infinity)
                }
            }
            ForEach(0..<(days.count / 7), id: \.self) { row in
                HStack(spacing: 0) {
                    ForEach(days[(row * 7)..<(row * 7 + 7)], id: \.self) { day in
                        let isSelected = calendar.isDate(day, inSameDayAs: selected)
                        let inMonth = calendar.isDate(day, equalTo: selected, toGranularity: .month)
                        let hasEvents = events.contains { $0.occurs(on: day) }
                        Button { selected = day } label: {
                            VStack(spacing: 2) {
                                Text(day.formatted(.dateTime.day()))
                                    .plimailFont(15, weight: .medium)
                                    .foregroundStyle(isSelected ? Color.onPrimary : inMonth ? Color.ink : Color.ink3)
                                    .frame(width: 32, height: 32)
                                    .background(isSelected ? Color.primaryFill : Color.clear, in: Circle())
                                Circle()
                                    .fill(hasEvents ? (isSelected ? Color.info : Color.connector) : Color.clear)
                                    .frame(width: 4, height: 4)
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(day.formatted(.dateTime.weekday(.wide).day().month(.wide)))
                        .accessibilityValue(hasEvents ? String(localized: "Des événements") : "")
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                }
            }
        }
        .gesture(
            DragGesture(minimumDistance: 30).onEnded { drag in
                guard abs(drag.translation.width) > abs(drag.translation.height) else { return }
                moveMonth(drag.translation.width < 0 ? 1 : -1)
            }
        )
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: Text("Mois suivant")) { moveMonth(1) }
        .accessibilityAction(named: Text("Mois précédent")) { moveMonth(-1) }
    }

    private func dayHeading(_ day: Date) -> some View {
        Text(day.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst)
            .plimailFont(13, weight: .medium)
            .foregroundStyle(Color.ink2)
            .padding(.top, mode == .list ? 6 : 0)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(mode == .list ? "" : "agendaDay")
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

    private var dayEvents: [CalendarEvent] {
        events.filter { $0.occurs(on: selected) }
    }

    private func color(of event: CalendarEvent) -> Color {
        calendars.first { $0.id == event.calendarId }.flatMap { Color(accountHex: $0.color) } ?? Color.info
    }

    private func moveWeek(_ weeks: Int) {
        if let next = Calendar.current.date(byAdding: .day, value: 7 * weeks, to: selected) { selected = next }
    }

    private func moveMonth(_ months: Int) {
        if let next = Calendar.current.date(byAdding: .month, value: months, to: selected) { selected = next }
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

/// The views of the agenda, as on the web.
enum AgendaMode: String, CaseIterable, Identifiable {
    case month, week, list

    var id: String { rawValue }

    var title: String {
        switch self {
        case .month: String(localized: "Mois")
        case .week: String(localized: "Semaine")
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
                Text(event.timeLabel())
                    .plimailFont(13)
                    .foregroundStyle(Color.ink2)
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

    init(calendars: [CalendarInfo], day: Date, editing: CalendarEvent? = nil, created: @escaping () -> Void) {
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
        .tint(Color.info)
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

/// An event: when and where, with "Modifier" and "Supprimer".
private struct EventDetailSheet: View {
    @Environment(\.dismiss) private var dismiss
    let event: CalendarEvent
    let color: Color
    let canEdit: Bool
    let edit: () -> Void
    let delete: () -> Void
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
                            .plimailFont(14).foregroundStyle(Color.ink2)
                        Text(event.timeLabel()).plimailFont(14).foregroundStyle(Color.ink2)
                    }
                    Spacer(minLength: 0)
                }
                .fixedSize(horizontal: false, vertical: true)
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
        .presentationDetents([.height(300), .large])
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
