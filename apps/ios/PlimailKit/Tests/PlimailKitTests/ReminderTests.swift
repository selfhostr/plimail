import Foundation
import HTTPTypes
import PlimailKitTesting
import PlimailWidgetData
import Testing

@testable import PlimailKit

private func signedIn() async throws -> (PlimailClient, FixtureTransport) {
    let transport = FixtureTransport()
    let client = PlimailClient(
        serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
    _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
    _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
    return (client, transport)
}

private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}

private let french = Locale(identifier: "fr_CH")
private let pointHebdo = "ce000001-0000-4000-8000-000000000001"

private func instant(_ text: String) -> Date {
    try! Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}

@Suite struct EventRemindersAPI {
    @Test func everyReminderOfAnEventIsRead() async throws {
        let (client, transport) = try await signedIn()
        let list = try await client.eventReminders(eventId: pointHebdo)
        #expect(list == [.before(minutes: 2880), .before(minutes: 120)])
        #expect(transport.requests.last?.path == "/api/calendar/events/\(pointHebdo)/reminders")
    }

    @Test func remindersAreWrittenForTheWholeSeries() async throws {
        let (client, transport) = try await signedIn()
        let at = instant("2026-12-03T07:00:00.000Z")
        try await client.setEventReminders(eventId: pointHebdo, [.before(minutes: 120), .at(at)], recurrenceId: "x")
        #expect(transport.requests.last?.method == .put)
        let body = try #require(transport.lastBody)
        #expect(body["scope"] as? String == "all")
        #expect(body["recurrenceId"] == nil || body["recurrenceId"] is NSNull)
        let sent = try #require(body["reminders"] as? [[String: Any]])
        #expect(sent.count == 2)
        #expect(sent[0]["kind"] as? String == "relative")
        #expect(sent[0]["minutes"] as? Int == 120)
        #expect(sent[1]["kind"] as? String == "absolute")
        #expect(sent[1]["at"] as? String == "2026-12-03T07:00:00.000Z")
    }

    @Test func noMoreThanFiveRemindersAreSent() async throws {
        let (client, transport) = try await signedIn()
        try await client.setEventReminders(eventId: pointHebdo, (1...7).map { .before(minutes: $0) })
        #expect((transport.lastBody?["reminders"] as? [Any])?.count == 5)
    }

    @Test func defaultsAreByCalendar() async throws {
        let (client, _) = try await signedIn()
        let defaults = try await client.reminderDefaults()
        #expect(defaults["cc000001-0000-4000-8000-000000000001"] == [.before(minutes: 15)])
        #expect(defaults["cc000002-0000-4000-8000-000000000002"] == nil)
    }

    @Test func dueRemindersKeepTheServerKey() async throws {
        let (client, transport) = try await signedIn()
        let now = instant("2026-12-03T00:00:00.000Z")
        let due = try await client.dueReminders(
            from: now, to: now.addingTimeInterval(14 * 86400), timeZone: TimeZone(identifier: "Europe/Zurich")!)
        #expect(due.map(\.summary) == ["Point hebdo", "Sport", "Revue du trimestre", "Anniversaire de Léa"])
        #expect(due[0].key == "\(pointHebdo)||\(Int(instant("2026-12-03T06:00:00.000Z").timeIntervalSince1970) / 60)")
        #expect(due[3].allDay)
        var zurich = Calendar(identifier: .gregorian)
        zurich.timeZone = TimeZone(identifier: "Europe/Zurich")!
        #expect(due[3].start == zurich.date(from: DateComponents(year: 2026, month: 12, day: 6)))
        let items = URLComponents(string: try #require(transport.requests.last?.path))?.queryItems ?? []
        #expect(items.contains(URLQueryItem(name: "tz", value: "Europe/Zurich")))
        #expect(items.contains { $0.name == "to" && $0.value?.hasPrefix("2026-12-17T") == true })
    }
}

@Suite struct InvitationsAPI {
    @Test func pendingInvitationsCarryTheOrganizer() async throws {
        let (client, _) = try await signedIn()
        let list = try await client.pendingInvitations()
        #expect(list.map(\.summary) == ["Réunion de jeudi (déplacée)", "Déjeuner d'équipe"])
        #expect(list[0].organizer == "Sophie Bernard")
        #expect(list[0].calendarId == "cc000002-0000-4000-8000-000000000002")
        #expect(list[1].calendarId == nil)
        #expect(list[1].location == "Le Bistrot")
    }

    @Test func aReplyNamesTheInvitationAndTheAnswer() async throws {
        let (client, transport) = try await signedIn()
        let invitation = try #require(try await client.pendingInvitations().last)
        try await client.reply(to: invitation, .declined)
        let body = try #require(transport.lastBody)
        #expect(transport.requests.last?.path == "/api/calendar/invitations/reply")
        #expect(body["uid"] as? String == "uid-dejeuner")
        #expect(body["status"] as? String == "DECLINED")
        #expect(body["calendarId"] == nil)
    }

    @Test func aReplyToAnInvitationGoneIsRefused() async throws {
        let (client, _) = try await signedIn()
        let gone = PendingInvitation(key: "k", uid: "nope", summary: "", start: .now, end: .now)
        await #expect(throws: PlimailError.self) { try await client.reply(to: gone, .accepted) }
    }
}

@Suite struct ReminderLabels {
    private let start = instant("2026-12-03T09:15:00.000Z")

    @Test func offsetsReadInTheirBestUnit() {
        #expect(EventReminder.offsetLabel(0) == "À l'heure de l'événement")
        #expect(EventReminder.offsetLabel(15) == "15 min avant")
        #expect(EventReminder.offsetLabel(120) == "2 h avant")
        #expect(EventReminder.offsetLabel(90) == "1 h 30 avant")
        #expect(EventReminder.offsetLabel(1440) == "1 jour avant")
        #expect(EventReminder.offsetLabel(2880) == "2 jours avant")
        #expect(EventReminder.offsetLabel(10080) == "1 semaine avant")
    }

    @Test func allDayRemindersReadAsADayAndATime() {
        let day = utc.startOfDay(for: start)
        let label = { (r: EventReminder) in
            r.label(allDay: true, start: day, calendar: utc, format: .twentyFourHour, locale: french)
        }
        #expect(label(.before(minutes: 900)) == "La veille à 09:00")
        #expect(label(.before(minutes: 360)) == "La veille à 18:00")
        #expect(label(.before(minutes: 2340)) == "2 jours avant à 09:00")
        #expect(label(.before(minutes: 9540)) == "1 semaine avant à 09:00")
        #expect(label(.at(day.addingTimeInterval(9 * 3600))) == "Le jour même à 09:00")
    }

    @Test func normalizedDropsDuplicatesAndPutsTheFirstDueFirst() {
        let list = EventReminder.normalized(
            [.before(minutes: 120), .before(minutes: 2880), .before(minutes: 120), .at(start)], start: start)
        #expect(list == [.before(minutes: 2880), .before(minutes: 120), .at(start)])
        #expect(EventReminder.normalized((0..<9).map { .before(minutes: $0) }, start: start).count == 5)
    }

    @Test func anInstantReminderMovesWithItsEvent() {
        #expect(EventReminder.at(start).moved(by: 3600) == .at(start.addingTimeInterval(3600)))
        #expect(EventReminder.before(minutes: 5).moved(by: 3600) == .before(minutes: 5))
    }
}

@Suite struct ReminderScheduling {
    private func due(_ key: String, at: String, start: String, allDay: Bool = false, location: String? = nil) -> DueReminder {
        let begin = allDay ? utc.date(from: DateComponents(year: 2026, month: 12, day: 6))! : instant(start)
        return DueReminder(
            key: key, eventId: "e-\(key)", calendarId: "c", summary: "Revue", location: location, allDay: allDay,
            start: begin, end: begin.addingTimeInterval(3600), at: instant(at))
    }

    @Test func onlyLaterRemindersAreScheduledTheNearestFirst() {
        let now = instant("2026-12-03T09:00:00.000Z")
        let planned = ReminderSchedule.plan(
            [
                due("b", at: "2026-12-03T12:00:00.000Z", start: "2026-12-03T12:15:00.000Z"),
                due("a", at: "2026-12-03T08:00:00.000Z", start: "2026-12-03T08:15:00.000Z"),
                due("c", at: "2026-12-03T10:00:00.000Z", start: "2026-12-03T10:15:00.000Z"),
                due("c", at: "2026-12-03T10:00:00.000Z", start: "2026-12-03T10:15:00.000Z"),
            ], now: now, calendar: utc, format: .twentyFourHour, locale: french)
        #expect(planned.map(\.id) == ["reminder:c", "reminder:b"])
        #expect(planned[0].userInfo["reminderEventId"] == "e-c")
    }

    /// « Aperçu des notifications » on « Aucun »: neither the event's name nor its place.
    @Test func aHiddenReminderSaysOnlyWhen() throws {
        let one = due("h", at: "2026-12-03T09:00:00.000Z", start: "2026-12-03T09:15:00.000Z", location: "Salle 2")
        let hidden = try #require(
            ReminderSchedule.plan(
                [one], now: instant("2026-12-03T08:00:00.000Z"), calendar: utc, format: .twentyFourHour, locale: french, hidesDetails: true
            ).first)
        #expect(hidden.title == "Rendez-vous" && hidden.body == "dans 15 min · 09:15")
        #expect(hidden.userInfo["reminderEventId"] == "e-h", "a tap still opens it")
    }

    @Test func theIOSLimitKeepsTheNearest() {
        let now = instant("2026-12-03T00:00:00.000Z")
        let many = (0..<100).map { i in
            let at = now.addingTimeInterval(Double(100 - i) * 600)
            let iso = at.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
            return due("k\(i)", at: iso, start: iso)
        }
        let planned = ReminderSchedule.plan(many, now: now, calendar: utc)
        #expect(planned.count == 64)
        #expect(planned.first?.id == "reminder:k99")
        #expect(planned.map(\.fireDate) == planned.map(\.fireDate).sorted())
    }

    @Test func theTextSaysHowSoonAndWhere() {
        let timed = due("t", at: "2026-12-03T09:00:00.000Z", start: "2026-12-03T09:15:00.000Z", location: "Salle 2")
        #expect(
            ReminderSchedule.body(timed, calendar: utc, format: .twentyFourHour, locale: french)
                == "dans 15 min · 09:15 · Salle 2")
        let earlier = due("u", at: "2026-12-01T09:15:00.000Z", start: "2026-12-03T09:15:00.000Z")
        #expect(ReminderSchedule.body(earlier, calendar: utc, format: .twentyFourHour, locale: french).hasPrefix("dans 2 jours · "))
        let allDay = due("d", at: "2026-12-05T09:00:00.000Z", start: "", allDay: true)
        #expect(ReminderSchedule.body(allDay, calendar: utc, locale: french) == "Demain · Toute la journée")
        #expect(ReminderSchedule.lead(2 * 3600) == "dans 2 h")
        #expect(ReminderSchedule.lead(0) == "Maintenant")
    }

    @Test func aTappedReminderNamesItsEvent() throws {
        let planned = try #require(
            ReminderSchedule.plan(
                [due("x", at: "2026-12-03T09:00:00.000Z", start: "2026-12-03T09:15:00.000Z")],
                now: instant("2026-12-03T08:00:00.000Z"), calendar: utc
            ).first)
        let link = try #require(ReminderNotification.link(userInfo: planned.userInfo))
        #expect(link.eventId == "e-x")
        #expect(link.start == instant("2026-12-03T09:15:00.000Z"))
        #expect(ReminderNotification.link(userInfo: ["messageId": "m"]) == nil)
    }
}

@Suite struct SearchPlaces {
    @Test func theSearchLooksInEveryFolderOfTheAccountByDefault() async throws {
        let (client, transport) = try await signedIn()
        _ = try await client.search("dîner", in: .standard(accountId: "acc-1"))
        var items = URLComponents(string: try #require(transport.requests.last?.path))?.queryItems ?? []
        #expect(items.contains(URLQueryItem(name: "accountId", value: "acc-1")))
        #expect(!items.contains { $0.name == "folder" })
        _ = try await client.search("dîner", in: .folder(accountId: "acc-1", path: "INBOX"))
        items = URLComponents(string: try #require(transport.requests.last?.path))?.queryItems ?? []
        #expect(items.contains(URLQueryItem(name: "folder", value: "INBOX")))
        _ = try await client.search("dîner", in: .standard(accountId: nil))
        items = URLComponents(string: try #require(transport.requests.last?.path))?.queryItems ?? []
        #expect(!items.contains { $0.name == "accountId" || $0.name == "folder" })
    }
}
