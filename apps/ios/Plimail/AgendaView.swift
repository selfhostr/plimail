import PlimailKit
import SwiftUI

/// docs/design/mobile/Agenda.dc.html: the month, "Aujourd'hui" and sync, the week (swipe for the next or the
/// previous one) with a dot under the days that have events, the chosen day's events in the colour of their
/// calendar, and the answer to an invitation (Accepter, Peut-être, Refuser).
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

    private var week: [Date] { Week.days(around: selected) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    Text(selected.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.ink2)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("agendaDay")
                    ForEach(dayEvents) { event in
                        EventCard(
                            event: event, color: color(of: event), answering: answering == event.id
                        ) { answer in
                            Task { await reply(event, answer) }
                        }
                    }
                    if loaded, dayEvents.isEmpty {
                        Text(failed ? "Impossible de charger l'agenda." : "Aucun événement ce jour.")
                            .font(.system(size: 15))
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
        .task(id: week.first) { await load() }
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
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 12)
                    .frame(height: 36)
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.lineStrong, lineWidth: 1))
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("todayButton")
                IconButton(symbol: "arrow.triangle.2.circlepath", label: String(localized: "Synchroniser"), size: 18, color: .ink2) {
                    Task { await sync() }
                }
                .disabled(syncing)
                .padding(.trailing, -10)
            }
            weekStrip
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
                            .font(.system(size: 12))
                            .foregroundStyle(Color.ink2)
                        Text(day.formatted(.dateTime.day()))
                            .font(.system(size: 16, weight: .medium))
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

    private var dayEvents: [CalendarEvent] {
        events.filter { $0.occurs(on: selected) }
    }

    private func color(of event: CalendarEvent) -> Color {
        calendars.first { $0.id == event.calendarId }.flatMap { Color(accountHex: $0.color) } ?? Color.info
    }

    private func moveWeek(_ weeks: Int) {
        if let next = Calendar.current.date(byAdding: .day, value: 7 * weeks, to: selected) { selected = next }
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
        guard let start = week.first, let end = Calendar.current.date(byAdding: .day, value: 7, to: start) else { return }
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
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Color.ink)
                Text(event.timeLabel())
                    .font(.system(size: 13))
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
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(tint)
                .padding(.horizontal, 12)
                .frame(height: 32)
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
    let created: () -> Void
    @State private var summary = ""
    @State private var calendarId: String
    @State private var allDay = false
    @State private var start: Date
    @State private var end: Date
    @State private var location = ""
    @State private var saving = false
    @State private var failure: String?

    init(calendars: [CalendarInfo], day: Date, created: @escaping () -> Void) {
        self.calendars = calendars
        self.created = created
        _calendarId = State(initialValue: calendars.first?.id ?? "")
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
            .navigationTitle("Nouvel événement")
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
                    Button("Ajouter") { Task { await save() } }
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
            if store.sample == nil { try await store.client.create(event) }
            created()
            store.show(String(localized: "Événement ajouté"))
            dismiss()
        } catch {
            failure = model.failure(error)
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
