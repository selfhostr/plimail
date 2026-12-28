import PlimailKit
import SwiftUI
import UIKit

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
        VStack(spacing: 0) {
            ZStack {
                Text("Agendas")
                    .plimailFont(17, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                HStack {
                    Spacer()
                    Button("OK") { dismiss() }
                        .plimailFont(15, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                        .accessibilityIdentifier("calendarsDoneButton")
                }
            }
            .padding(.horizontal, 16)
            .frame(height: 56)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(groups) { group in
                        sectionTitle(group.title)
                        card {
                            ForEach(Array(group.entries.enumerated()), id: \.element.id) { index, entry in
                                if index > 0 { Rectangle().fill(Color.line).frame(height: 1) }
                                row(entry)
                                    .themedContextMenu(
                                        isEnabled: entry.kind == .subscription || (entry.kind == .shared && !entry.pending)
                                    ) {
                                        let action =
                                            entry.kind == .subscription
                                            ? MenuAction(title: String(localized: "Se désabonner"), symbol: "minus.circle", role: .destructive) {
                                                Task { await unsubscribe(entry) }
                                            }
                                            : MenuAction(title: String(localized: "Ne plus suivre"), symbol: "minus.circle", role: .destructive) {
                                                Task { await leave(entry) }
                                            }
                                        return [MenuSection([action])]
                                    }
                            }
                        }
                        if group.id == "shared" {
                            Text("Un agenda partagé reste affiché tant que vous le suivez. Appuyez longuement dessus pour ne plus le suivre.")
                                .plimailFont(13)
                                .foregroundStyle(Color.ink2)
                                .padding(.horizontal, 16)
                                .padding(.top, -16)
                                .padding(.bottom, 24)
                        }
                    }
                    if loaded, groups.isEmpty, failure == nil {
                        Text("Aucun agenda.").plimailFont(15).foregroundStyle(Color.ink2).padding(16)
                    }
                    card {
                        Button {
                            address = ""
                            subscribing = true
                        } label: {
                            Label("S'abonner à un agenda…", systemImage: "plus")
                                .plimailFont(15)
                                .foregroundStyle(Color.ink)
                                .padding(.horizontal, 14)
                                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("subscribeCalendarRow")
                    }
                    Text("Collez l'adresse .ics d'un agenda, par exemple le lien public qu'une personne vous a envoyé.")
                        .plimailFont(13)
                        .foregroundStyle(Color.ink2)
                        .padding(.horizontal, 16)
                        .padding(.top, -16)
                    if let failure { ErrorText(message: failure).padding(16) }
                }
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .overlay { if !loaded { ProgressView().tint(Color.ink2) } }
        }
        .background(Color.surfaceRaised)
        .alert("S'abonner à un agenda", isPresented: $subscribing) {
            TextField("https://…/agenda.ics", text: $address)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("S'abonner") { Task { await subscribe() } }
            Button("Annuler", role: .cancel) {}
        }
        .tint(Color.ink)
        .presentationBackground(Color.surfaceRaised)
        .presentationCornerRadius(20)
        .presentationDragIndicator(.visible)
        .task { await load() }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .plimailFont(13, weight: .medium)
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
    }

    /// The rounded block that holds a group's rows.
    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 0, content: content)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.line, lineWidth: 1))
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
    }

    @ViewBuilder private func row(_ entry: CalendarEntry) -> some View {
        HStack(spacing: 12) {
            Circle()
                .fill(Color(accountHex: entry.color) ?? Color.info)
                .frame(width: 12, height: 12)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name).plimailFont(15).foregroundStyle(Color.ink).lineLimit(1)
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
                    .tint(Color(uiColor: UIColor.token(.signal)))
                    .accessibilityIdentifier("calendarToggle-\(entry.id)")
            }
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 48)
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
