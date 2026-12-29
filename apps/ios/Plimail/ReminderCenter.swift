import Foundation
import Observation
import PlimailKit
import PlimailPush
import PlimailWidgetData
import UserNotifications

/// The reminders of the coming two weeks as local notifications: the server sends the app nothing for a reminder.
/// Scheduled again when the app comes to the front, when the agenda syncs and when an event is saved; each one is
/// named after the server's key, so a second pass replaces it instead of adding a twin.
@MainActor @Observable
final class ReminderCenter {
    static let shared = ReminderCenter()

    /// A tapped reminder's event: the agenda opens it, then sets this back to nil.
    var opening: ReminderLink?

    struct ReminderLink: Equatable {
        let eventId: String
        let start: Date
    }

    @ObservationIgnored private var lastRun: Date?
    @ObservationIgnored private var running: Task<Void, Never>?

    /// `force`: an event or a reminder just changed; otherwise a pass less than 5 minutes old is enough.
    /// `mayAsk`: the agenda is on screen, where asking for the permission makes sense; a pass at launch never asks.
    func refresh(client: PlimailClient, format: TimeFormat, force: Bool = false, mayAsk: Bool = false) {
        if !force, !mayAsk || asked, let lastRun, Date.now.timeIntervalSince(lastRun) < 300 { return }
        lastRun = .now
        last = (client, format)
        running?.cancel()
        running = Task { await schedule(client: client, format: format, mayAsk: mayAsk) }
    }

    /// The client and the clock of the last pass, for one that a setting asks for.
    @ObservationIgnored private var last: (client: PlimailClient, format: TimeFormat)?

    /// « Aperçu des notifications » changed: what is already scheduled loses its words at once, even without a network, then all
    /// is scheduled again with the new choice.
    func previewChanged() async {
        if hidesDetails {
            let center = UNUserNotificationCenter.current()
            for request in await center.pendingNotificationRequests() where request.identifier.hasPrefix(ReminderNotification.prefix) {
                guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else { continue }
                content.title = ReminderSchedule.hiddenTitle
                content.body = ""
                try? await center.add(UNNotificationRequest(identifier: request.identifier, content: content, trigger: request.trigger))
            }
        }
        if let last { refresh(client: last.client, format: last.format, force: true) }
    }

    private var hidesDetails: Bool { NotificationPreview.load(from: PushCenter.previewDefaults) == .hidden }

    /// Asked once per launch at most.
    @ObservationIgnored private var asked = false

    private func schedule(client: PlimailClient, format: TimeFormat, mayAsk: Bool) async {
        let now = Date.now
        guard let end = Calendar.current.date(byAdding: .day, value: ReminderSchedule.days, to: now),
            let due = try? await client.dueReminders(from: now, to: end), !Task.isCancelled
        else { return }
        let planned = ReminderSchedule.plan(due, now: now, format: format, hidesDetails: hidesDetails)
        let center = UNUserNotificationCenter.current()
        // The permission push asks for, asked here too, in the agenda, the first time there is something to remind of.
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined:
            guard mayAsk, !asked, !planned.isEmpty else { return }
            asked = true
            guard (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) == true else { return }
        case .authorized, .provisional, .ephemeral:
            break
        default:
            return
        }
        guard !Task.isCancelled else { return }
        let wanted = Set(planned.map(\.id))
        let stale = await center.pendingNotificationRequests().map(\.identifier)
            .filter { $0.hasPrefix(ReminderNotification.prefix) && !wanted.contains($0) }
        center.removePendingNotificationRequests(withIdentifiers: stale)
        for reminder in planned {
            guard !Task.isCancelled else { return }
            let content = UNMutableNotificationContent()
            content.title = reminder.title
            content.body = reminder.body
            // The same words, sound, thread and category as the pushed reminder (NotificationService).
            content.subtitle = CalendarReminderNotification.kindWords
            content.sound = UNNotificationSound(
                named: UNNotificationSoundName(rawValue: NotificationKind.calendar.soundFile))
            content.threadIdentifier = CalendarReminderNotification.thread
            content.categoryIdentifier = CalendarReminderNotification.category
            content.userInfo = reminder.userInfo
            let when = Calendar.current.dateComponents(
                [.year, .month, .day, .hour, .minute, .second], from: reminder.fireDate)
            let request = UNNotificationRequest(
                identifier: reminder.id, content: content,
                trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false))
            try? await center.add(request)
        }
    }

    /// On sign-out: no reminder of the account stays scheduled. Those of whoever signed in meanwhile stay: their first pass
    /// takes off the ones it does not know.
    func clear(isStillOut: @MainActor () -> Bool) async {
        running?.cancel()
        lastRun = nil
        last = nil
        opening = nil
        let center = UNUserNotificationCenter.current()
        let ids = await center.pendingNotificationRequests().map(\.identifier)
            .filter { $0.hasPrefix(ReminderNotification.prefix) }
        if isStillOut() { center.removePendingNotificationRequests(withIdentifiers: ids) }
    }

    func open(eventId: String, start: Date) {
        opening = ReminderLink(eventId: eventId, start: start)
    }
}
