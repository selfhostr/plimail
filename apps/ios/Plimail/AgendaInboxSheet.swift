import PlimailKit
import PlimailWidgetData
import SwiftUI

/// "À traiter", from the bell of the agenda: the invitations waiting for an answer, each on a card with its three
/// answers, then the reminders of the next 24 hours. "Plus tard" leaves the invitation open and closes the sheet. A tap
/// on a reminder opens its event.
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
                    if !invitations.isEmpty {
                        sectionTitle(String(localized: "Invitations"), count: invitations.count)
                        VStack(spacing: 10) {
                            ForEach(invitations) { invitationCard($0) }
                        }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 22)
                    }
                    if !reminders.isEmpty {
                        sectionTitle(String(localized: "Rappels"), count: nil)
                        Card {
                            ForEach(Array(reminders.enumerated()), id: \.element.id) { index, reminder in
                                if index > 0 { RowDivider().padding(.leading, 14) }
                                reminderRow(reminder)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 22)
                    }
                }
                .padding(.top, 4)
                .animation(.snappy(duration: 0.25), value: invitations.map(\.id))
            }
            .scrollBounceBehavior(.basedOnSize)
            .overlay {
                if invitations.isEmpty && reminders.isEmpty {
                    if remindersLoaded {
                        EmptyState(text: String(localized: "Rien à traiter"), symbol: "checkmark.circle")
                            .padding(.bottom, 40)
                            .accessibilityIdentifier("agendaInboxEmpty")
                    } else {
                        ProgressView().tint(Color.ink2)
                    }
                }
            }
            .accessibilityIdentifier("agendaInbox")
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationDetents([.medium, .large])
        .presentationBackground(Color.canvas)
        .task { await loadReminders() }
    }

    private func sectionTitle(_ text: String, count: Int?) -> some View {
        HStack(spacing: 6) {
            Text(text).plimailFont(13, weight: .semibold).foregroundStyle(Color.ink2)
            if let count {
                Text("\(count)").plimailFont(13, weight: .semibold, digits: true).foregroundStyle(Color.ink3)
            }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 8)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    // MARK: Invitations

    private func invitationCard(_ invitation: PendingInvitation) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(invitation.summary.isEmpty ? String(localized: "(sans titre)") : invitation.summary)
                    .plimailFont(16, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                detail(when(invitation), symbol: "clock")
                if !invitation.organizer.isEmpty {
                    detail(invitation.organizer, symbol: "person")
                }
                if let place = invitation.location?.trimmingCharacters(in: .whitespacesAndNewlines), !place.isEmpty {
                    detail(place, symbol: "mappin.and.ellipse")
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("invitationRow")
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
                    choice(String(localized: "Plus tard"), filled: false, tint: .ink2, id: "laterInvitationButton") {
                        dismiss()
                    }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.line, lineWidth: 1))
        .transition(.asymmetric(insertion: .opacity, removal: .opacity.combined(with: .scale(scale: 0.96))))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("invitationCard")
    }

    private func detail(_ text: String, symbol: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).plimailFont(12, weight: .medium).foregroundStyle(Color.ink3).frame(width: 16)
            Text(text).plimailFont(14, digits: true).foregroundStyle(Color.ink2).lineLimit(2)
        }
    }

    private func choice(
        _ title: String, filled: Bool, tint: Color, id: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .plimailFont(14, weight: .semibold)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .foregroundStyle(tint)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(filled ? Color.primaryFill : Color.surface2, in: RoundedRectangle(cornerRadius: 11))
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
            var mail = EventMail.fine
            if store.sample == nil { mail = try await store.client.reply(to: invitation, answer) }
            withAnimation(.snappy(duration: 0.25)) {
                invitations.removeAll { $0.id == invitation.id }
            }
            if let untold = mail.answerText {
                store.show(untold, isError: true, stays: true)
            } else {
                store.show(answer == .accepted ? String(localized: "Invitation acceptée") : String(localized: "Invitation refusée"))
            }
            answered()
            // The sheet stays while something is left to process, and closes once nothing is.
            if invitations.isEmpty && reminders.isEmpty { dismiss() }
        } catch let error as PlimailError where error.isAnswerBusy {
            // An earlier answer may be written already: the list is read again.
            store.show(PlimailError.answerBusyText)
            answered()
        } catch PlimailError.rejected("notFound", _) {
            // Answered elsewhere meanwhile: nothing left to answer here.
            invitations.removeAll { $0.id == invitation.id }
            answered()
            if invitations.isEmpty && reminders.isEmpty { dismiss() }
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
