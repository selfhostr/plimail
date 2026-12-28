import Foundation
import Testing

@testable import PlimailPush

@Suite struct CalendarReminderNotificationText {
    private static let event = "d0000000-0000-4000-8000-000000000001"
    private static let paris = TimeZone(identifier: "Europe/Paris")!
    private static let french = Locale(identifier: "fr_FR")

    private func payload(
        summary: String? = "Point équipe", location: String? = "Salle 4", allDay: Bool = false,
        start: String = "2026-12-18T13:00:00.000Z", recurrence: String = "null", type: String = "calendar_reminder", v: Int = 1
    ) -> Data {
        let optional = [summary.map { #""summary":"\#($0)""# }, location.map { #""location":"\#($0)""# }].compactMap { $0 }
            .joined(separator: ",")
        return Data("""
            {"v":\(v),"type":"\(type)","key":"\(Self.event)||29000000","eventId":"\(Self.event)","recurrenceId":\(recurrence),
             "at":"2026-12-18T12:00:00.000Z","start":"\(start)","end":"2026-12-18T14:00:00.000Z","allDay":\(allDay)\(optional.isEmpty ? "" : "," + optional)}
            """.utf8)
    }

    private func shown(_ data: Data) throws -> CalendarReminderNotification {
        CalendarReminderNotification(
            try #require(CalendarReminderPush.parse(data)), timeZone: Self.paris, locale: Self.french)
    }

    @Test func theSummaryIsTheTitleAndTheLocalStartAndThePlaceTheBody() throws {
        let notification = try shown(payload())
        #expect(notification.title == "Point équipe")
        // 13:00 UTC is 14:00 in Paris in December.
        #expect(notification.body == "14:00 · Salle 4")
        #expect(notification.threadIdentifier == "calendar")
        #expect(notification.subtitle == "Agenda")
        #expect(notification.categoryIdentifier == "calendar_reminder")
        #expect(notification.eventId == Self.event)
    }

    @Test func withoutPreviewsItIsARendezVousAtTheStartTime() throws {
        let notification = try shown(payload(summary: nil, location: nil))
        #expect(notification.title == "Rendez-vous")
        #expect(notification.body == "14:00")
        #expect(try shown(payload(summary: "  ", location: " ")).title == "Rendez-vous")
    }

    @Test func anAllDayEventSaysSoInsteadOfATime() throws {
        let notification = try shown(payload(location: nil, allDay: true, start: "2026-12-24"))
        #expect(notification.body == "Toute la journée")
        #expect(try shown(payload(allDay: true, start: "2026-12-24")).body == "Toute la journée · Salle 4")
        let push = try #require(CalendarReminderPush.parse(payload(allDay: true, start: "2026-12-24")))
        var paris = Calendar(identifier: .gregorian)
        paris.timeZone = Self.paris
        #expect(paris.dateComponents([.year, .month, .day, .hour], from: try #require(push.startDate(timeZone: Self.paris)))
            == DateComponents(year: 2026, month: 12, day: 24, hour: 0))
    }

    @Test func theAppsClockChoiceFormatsTheTime() throws {
        let push = try #require(CalendarReminderPush.parse(payload()))
        let notification = CalendarReminderNotification(push, timeZone: Self.paris, time: { _ in "2:00 PM" })
        #expect(notification.body == "2:00 PM · Salle 4")
    }

    @Test func aTapCarriesTheEventTheOccurrenceAndTheStartInTheUserInfo() throws {
        let notification = try shown(payload(recurrence: #""2026-12-18T13:00:00.000Z""#))
        #expect(notification.userInfo["eventId"] == Self.event)
        #expect(notification.userInfo["recurrenceId"] == "2026-12-18T13:00:00.000Z")
        #expect(notification.userInfo["start"] == "2026-12-18T13:00:00.000Z")
        // The keys the phone's own reminders use, so that one tap path opens both.
        #expect(notification.userInfo["reminderEventId"] == Self.event)
        #expect(Double(try #require(notification.userInfo["reminderStart"])) == 1_797_598_800)
        #expect(try shown(payload()).userInfo["recurrenceId"] == "")
        // The phone's own notification of the same reminder, taken off when the push shows.
        #expect(notification.localIdentifier == "reminder:\(Self.event)||29000000")
    }

    @Test func aPayloadItDoesNotKnowIsNotAReminder() {
        #expect(CalendarReminderPush.parse(payload(v: 2)) == nil)
        #expect(CalendarReminderPush.parse(payload(type: "new_mail")) == nil)
        #expect(CalendarReminderPush.parse(Data("{}".utf8)) == nil)
        // And a reminder is not a new mail.
        #expect(NewMailPush.parse(payload()) == nil)
    }
}

#if canImport(CryptoKit)
@Suite struct ReceivingAReminderPush {
    private func userInfo(_ json: String, for keys: PushKeys) throws -> [AnyHashable: Any] {
        ["p": Base64URL.encode(try Sender.encrypt(Data(json.utf8), for: keys, rs: 4096, padding: 12))]
    }

    private static let reminder = """
        {"v":1,"type":"calendar_reminder","key":"e||1","eventId":"e","recurrenceId":null,"at":"2026-12-18T12:00:00Z",
         "start":"2026-12-18T13:00:00Z","end":"2026-12-18T14:00:00Z","allDay":false,"summary":"Point","location":null}
        """

    @Test func aReminderIsNotTheGenericNouveauMessage() throws {
        let keys = PushKeys.generate()
        let info = try userInfo(Self.reminder, for: keys)
        guard case .calendarReminder(let push)? = PushReceiver.decrypted(userInfo: info, keys: keys) else {
            Issue.record("a reminder decrypts to a reminder")
            return
        }
        #expect(push.summary == "Point")
        // The mail path never reads it: it would have fallen back to "Nouveau message".
        #expect(PushReceiver.push(userInfo: info, keys: keys) == nil)
    }

    @Test func mailStaysMailAndTheRestIsNothing() throws {
        let keys = PushKeys.generate()
        let mail = #"{"v":1,"type":"new_mail","accountId":"a","folder":"INBOX","count":1,"messageId":"m"}"#
        guard case .mail(let push)? = PushReceiver.decrypted(userInfo: try userInfo(mail, for: keys), keys: keys) else {
            Issue.record("new mail decrypts to mail")
            return
        }
        #expect(push.messageId == "m")
        #expect(PushReceiver.decrypted(userInfo: try userInfo(Self.reminder, for: keys), keys: .generate()) == nil)
        #expect(PushReceiver.decrypted(userInfo: try userInfo(#"{"v":1,"type":"other"}"#, for: keys), keys: keys) == nil)
    }
}
#endif
