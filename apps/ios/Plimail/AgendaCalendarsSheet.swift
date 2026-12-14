import PlimailKit
import SwiftUI

/// "Agendas": every calendar, by account, then the subscriptions and what others share, each with a switch to show
/// or hide it in the views. The switch is the server's flag, so the web follows. A subscription (by `.ics` address)
/// or a share is dropped with a swipe to the left.
struct AgendaCalendarsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var entries: [CalendarEntry] = []
    @State private var loaded = false
    @State private var failure: String?
    @State private var subscribing = false
    @State private var address = ""

    private var groups: [CalendarGroup] { CalendarCatalog.groups(entries) }

    var body: some View {
        NavigationStack {
            List {
                ForEach(groups) { group in
                    Section {
                        ForEach(group.entries) { entry in
                            row(entry)
                                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                    if entry.kind == .subscription {
                                        Button("Se désabonner", role: .destructive) { Task { await unsubscribe(entry) } }
                                    } else if entry.kind == .shared, !entry.pending {
                                        Button("Ne plus suivre", role: .destructive) { Task { await leave(entry) } }
                                    }
                                }
                        }
                    } header: {
                        Text(group.title)
                    } footer: {
                        if group.id == "shared" {
                            Text("Un agenda partagé reste affiché tant que vous le suivez. Glissez-le vers la gauche pour ne plus le suivre.")
                        }
                    }
                }
                if loaded, groups.isEmpty, failure == nil {
                    Section { Text("Aucun agenda.").foregroundStyle(Color.ink2) }
                }
                Section {
                    Button {
                        address = ""
                        subscribing = true
                    } label: {
                        Label("S'abonner à un agenda…", systemImage: "plus")
                    }
                    .accessibilityIdentifier("subscribeCalendarRow")
                } footer: {
                    Text("Collez l'adresse .ics d'un agenda, par exemple le lien public qu'une personne vous a envoyé.")
                }
                if let failure { Section { ErrorText(message: failure) } }
            }
            .scrollContentBackground(.hidden)
            .background(Color.canvas)
            .overlay { if !loaded { ProgressView().tint(Color.ink2) } }
            .navigationTitle("Agendas")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Terminé") { dismiss() }
                        .accessibilityIdentifier("calendarsDoneButton")
                }
            }
            .alert("S'abonner à un agenda", isPresented: $subscribing) {
                TextField("https://…/agenda.ics", text: $address)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("S'abonner") { Task { await subscribe() } }
                Button("Annuler", role: .cancel) {}
            }
        }
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
        .task { await load() }
    }

    @ViewBuilder private func row(_ entry: CalendarEntry) -> some View {
        HStack(spacing: 12) {
            Circle()
                .fill(Color(accountHex: entry.color) ?? Color.info)
                .frame(width: 12, height: 12)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1)
                if let caption = caption(entry) {
                    Text(caption).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if entry.pending {
                Button("Refuser") { Task { await answer(entry, accept: false) } }
                    .buttonStyle(.borderless)
                    .foregroundStyle(Color.ink2)
                Button("Accepter") { Task { await answer(entry, accept: true) } }
                    .buttonStyle(.borderless)
                    .foregroundStyle(Color.ink)
            } else if entry.canToggle {
                Toggle(entry.name, isOn: visibleBinding(entry))
                    .labelsHidden()
                    .tint(Color.ink)
                    .accessibilityIdentifier("calendarToggle-\(entry.id)")
            }
        }
    }

    private func caption(_ entry: CalendarEntry) -> String? {
        if let owner = entry.owner {
            return entry.pending
                ? String(localized: "Partagé par \(owner), à accepter")
                : String(localized: "Partagé par \(owner)")
        }
        return entry.readOnly ? String(localized: "Lecture seule") : nil
    }

    private func visibleBinding(_ entry: CalendarEntry) -> Binding<Bool> {
        Binding(
            get: { entries.first { $0.id == entry.id }?.visible ?? entry.visible },
            set: { visible in Task { await setVisible(entry, visible) } })
    }

    // MARK: Actions

    private func load() async {
        let store = self.store
        let model = self.model
        if let sample = store.sample {
            entries = sample.calendars.map {
                CalendarEntry(id: $0.id, accountId: $0.accountId, accountName: "Démo", name: $0.name, color: $0.color)
            }
            loaded = true
            return
        }
        do {
            entries = try await store.client.calendarEntries()
            failure = nil
        } catch {
            if let message = model.failure(error) { failure = message }
        }
        loaded = true
    }

    private func setVisible(_ entry: CalendarEntry, _ visible: Bool) async {
        let store = self.store
        let model = self.model
        replace(entry.id) { $0.visible = visible }
        guard store.sample == nil else { return }
        do {
            try await store.client.setCalendarVisible(id: entry.id, visible)
            failure = nil
        } catch {
            replace(entry.id) { $0.visible = !visible }
            if let message = model.failure(error) { failure = message }
        }
    }

    private func replace(_ id: String, _ change: (inout CalendarEntry) -> Void) {
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return }
        change(&entries[index])
    }

    private func subscribe() async {
        let store = self.store
        let model = self.model
        let url = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !url.isEmpty, store.sample == nil else { return }
        do {
            try await store.client.subscribeCalendar(url: url)
            store.show(String(localized: "Abonnement ajouté"))
            await load()
        } catch {
            if let message = model.failure(error) { failure = message }
        }
    }

    private func unsubscribe(_ entry: CalendarEntry) async {
        let store = self.store
        let model = self.model
        do {
            if store.sample == nil { try await store.client.unsubscribeCalendar(id: entry.id) }
            entries.removeAll { $0.id == entry.id }
        } catch {
            if let message = model.failure(error) { failure = message }
        }
    }

    private func leave(_ entry: CalendarEntry) async {
        guard let shareId = entry.shareId else { return }
        let store = self.store
        let model = self.model
        do {
            if store.sample == nil { try await store.client.leaveShare(shareId: shareId) }
            entries.removeAll { $0.id == entry.id }
        } catch {
            if let message = model.failure(error) { failure = message }
        }
    }

    private func answer(_ entry: CalendarEntry, accept: Bool) async {
        guard let shareId = entry.shareId else { return }
        let store = self.store
        let model = self.model
        do {
            if store.sample == nil { try await store.client.answerShare(shareId: shareId, accept: accept) }
            await load()
        } catch {
            if let message = model.failure(error) { failure = message }
        }
    }
}
