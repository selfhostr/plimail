import PlimailKit
import PlimailWidgetData
import SwiftUI

/// "À traiter", from the bell of the agenda: the invitations waiting for an answer, then the reminders of the next
/// 24 hours. A tap on an invitation offers Accepter, Refuser and Plus tard; "Plus tard" only closes the choice, the
/// invitation stays open. A tap on a reminder opens its event.
struct AgendaInboxSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.timeFormat) private var timeFormat
    @Binding var invitations: [PendingInvitation]
    /// Calendars by id, for the colour of a reminder's event.
    let calendars: [CalendarInfo]
    /// An invitation was answered: the agenda reloads.
    let answered: () -> Void
    @State private var reminders: [DueReminder] = []
    @State private var remindersLoaded = false
    @State private var chosen: String?
    @State private var replying: String?

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Text("À traiter")
                    .plimailFont(17, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                HStack {
                    Spacer()
                    Button("OK") { dismiss() }
                        .plimailFont(15, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                        .accessibilityIdentifier("agendaInboxDoneButton")
                }
            }
            .padding(.horizontal, 16)
            .frame(height: 56)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    sectionTitle(String(localized: "Invitations"))
                    if invitations.isEmpty {
                        empty(String(localized: "Aucune invitation en attente."))
                    } else {
                        card {
                            ForEach(Array(invitations.enumerated()), id: \.element.id) { index, invitation in
                                if index > 0 { Rectangle().fill(Color.line).frame(height: 1) }
                                invitationRow(invitation)
                            }
                        }
                    }
                    sectionTitle(String(localized: "Prochains rappels"))
                    if !remindersLoaded {
                        ProgressView().tint(Color.ink2).frame(maxWidth: .infinity).padding(.bottom, 24)
                    } else if reminders.isEmpty {
                        empty(String(localized: "Aucun rappel dans les prochaines 24 heures."))
                    } else {
                        card {
                            ForEach(Array(reminders.enumerated()), id: \.element.id) { index, reminder in
                                if index > 0 { Rectangle().fill(Color.line).frame(height: 1) }
                                reminderRow(reminder)
                            }
                        }
                    }
                }
                .padding(.top, 4)
            }
            .accessibilityIdentifier("agendaInbox")
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationDetents([.medium, .large])
        .presentationBackground(Color.canvas)
        .task { await loadReminders() }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .plimailFont(13, weight: .medium)
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            .accessibilityAddTraits(.isHeader)
    }

    private func empty(_ text: String) -> some View {
        Text(text)
            .plimailFont(15)
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 0, content: content)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.line, lineWidth: 1))
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
    }

    // MARK: Invitations

    @ViewBuilder private func invitationRow(_ invitation: PendingInvitation) -> some View {
        let open = chosen == invitation.id
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.snappy(duration: 0.25)) { chosen = open ? nil : invitation.id }
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    if !invitation.organizer.isEmpty {
                        Text(invitation.organizer)
                            .plimailFont(13)
                            .foregroundStyle(Color.ink2)
                            .lineLimit(1)
                    }
                    Text(invitation.summary.isEmpty ? String(localized: "(sans titre)") : invitation.summary)
                        .plimailFont(16, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .multilineTextAlignment(.leading)
                    Text(when(invitation))
                        .plimailFont(14, digits: true)
                        .foregroundStyle(Color.ink2)
                    if let place = invitation.location?.trimmingCharacters(in: .whitespacesAndNewlines), !place.isEmpty {
                        Label(place, systemImage: "mappin.and.ellipse")
                            .plimailFont(14)
                            .foregroundStyle(Color.ink2)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(open ? "" : String(localized: "Répondre"))
            .accessibilityIdentifier("invitationRow")
            if open {
                HStack(spacing: 8) {
                    if replying == invitation.id {
                        ProgressView().tint(Color.ink2).frame(maxWidth: .infinity, minHeight: 44)
                    } else {
                        choice(String(localized: "Accepter"), filled: true, tint: .onPrimary, id: "acceptInvitationButton") {
                            Task { await reply(invitation, .accepted) }
                        }
                        choice(String(localized: "Refuser"), filled: false, tint: .warningInk, id: "declineInvitationButton") {
                            Task { await reply(invitation, .declined) }
                        }
                        choice(String(localized: "Plus tard"), filled: false, tint: .ink, id: "laterInvitationButton") {
                            withAnimation(.snappy(duration: 0.25)) { chosen = nil }
                        }
                    }
                }
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }

    private func choice(
        _ title: String, filled: Bool, tint: Color, id: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .plimailFont(14, weight: .semibold)
                .foregroundStyle(tint)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(filled ? Color.primaryFill : Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 10))
                .overlay {
                    if !filled { RoundedRectangle(cornerRadius: 10).stroke(Color.lineStrong, lineWidth: 1) }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }

    /// "Jeu. 18 décembre · 13:00 – 14:00", or "· Toute la journée".
    private func when(_ invitation: PendingInvitation) -> String {
        let day = invitation.start.formatted(.dateTime.weekday(.abbreviated).day().month(.wide)).capitalizedFirst
        if invitation.allDay { return "\(day) · \(String(localized: "Toute la journée"))" }
        return "\(day) · \(timeFormat.range(invitation.start, invitation.end))"
    }

    /// The server mails the answer to the organizer and writes it in the calendar; the invitation then leaves the list.
    private func reply(_ invitation: PendingInvitation, _ answer: CalendarEvent.Answer) async {
        let store = self.store
        let model = self.model
        replying = invitation.id
        defer { replying = nil }
        do {
            if store.sample == nil { try await store.client.reply(to: invitation, answer) }
            withAnimation(.snappy(duration: 0.25)) {
                invitations.removeAll { $0.id == invitation.id }
                chosen = nil
            }
            store.show(answer == .accepted ? String(localized: "Invitation acceptée") : String(localized: "Invitation refusée"))
            answered()
        } catch PlimailError.rejected("notFound", _) {
            // Answered elsewhere meanwhile: nothing left to answer here.
            invitations.removeAll { $0.id == invitation.id }
            answered()
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }

    // MARK: Reminders

    private func reminderRow(_ reminder: DueReminder) -> some View {
        Button {
            ReminderCenter.shared.open(eventId: reminder.eventId, start: reminder.start)
            dismiss()
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Text(timeFormat.time(reminder.at))
                    .plimailFont(14, weight: .semibold, digits: true)
                    .foregroundStyle(Color.ink)
                    .frame(minWidth: 52, alignment: .leading)
                RoundedRectangle(cornerRadius: 2)
                    .fill(calendars.first { $0.id == reminder.calendarId }.flatMap { Color(accountHex: $0.color) } ?? Color.info)
                    .frame(width: 4)
                VStack(alignment: .leading, spacing: 3) {
                    Text(reminder.summary.isEmpty ? String(localized: "(sans titre)") : reminder.summary)
                        .plimailFont(15, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .multilineTextAlignment(.leading)
                    Text(ReminderSchedule.body(reminder, format: timeFormat))
                        .plimailFont(13, digits: true)
                        .foregroundStyle(Color.ink2)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("upcomingReminderRow")
    }

    private func loadReminders() async {
        let store = self.store
        defer { remindersLoaded = true }
        guard store.sample == nil else { return }
        let now = Date.now
        reminders = (try? await store.client.dueReminders(from: now, to: now.addingTimeInterval(24 * 3600))) ?? []
    }
}
