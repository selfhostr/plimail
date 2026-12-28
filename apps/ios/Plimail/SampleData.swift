import Foundation
import PlimailKit
import SwiftUI

/// The example data of the previews (`#Preview`), close to the mockups of the mobile mockups. A `MailStore`
/// holding it answers from it instead of the server.
struct SampleData {
    var user = User(id: "u", username: "alex", displayName: "Alex Martin")
    var accounts: [MailAccount]
    var mailboxes: [String: [Mailbox]]
    var messages: [MessageSummary]
    var detail: MessageDetail
    var body: MessageBody
    var calendars: [CalendarInfo]
    var events: [CalendarEvent]
    var contacts: [Contact]
    var sessions: [DeviceSession]

    static let preview: SampleData = {
        let now = Date.now
        let hour: TimeInterval = 3600
        let today = Calendar.current.startOfDay(for: now)
        let accounts = [
            MailAccount(id: "a1", name: "Personnel", email: "alex@example.org", color: "#7da9ff", senderName: "Alex Martin"),
            MailAccount(
                id: "a2", name: "Projets", email: "hello@example.org", color: "#2fd17c", hasError: true,
                syncStatus: AccountSyncStatus(
                    lastSuccessAt: now.addingTimeInterval(-5 * hour), lastErrorAt: now.addingTimeInterval(-hour / 4),
                    lastErrorReason: .authRefused)),
            MailAccount(id: "a3", name: "Association", email: "admin@example.org", color: "#f2b033"),
        ]
        let mailboxes: [String: [Mailbox]] = [
            "a1": [
                Mailbox(id: "f1", accountId: "a1", path: "INBOX", name: "INBOX", role: .inbox, unreadCount: 3),
                Mailbox(id: "f2", accountId: "a1", path: "Drafts", name: "Drafts", role: .drafts),
                Mailbox(id: "f3", accountId: "a1", path: "Sent", name: "Sent", role: .sent),
                Mailbox(id: "f4", accountId: "a1", path: "Archive", name: "Archive", role: .archive),
                Mailbox(id: "f5", accountId: "a1", path: "Trash", name: "Trash", role: .trash),
                Mailbox(id: "f6", accountId: "a1", path: "Voyages", name: "Voyages", role: .other, isHidden: true),
            ],
            "a2": [
                Mailbox(id: "f7", accountId: "a2", path: "INBOX", name: "INBOX", role: .inbox, unreadCount: 2),
                Mailbox(id: "f8", accountId: "a2", path: "Sent", name: "Sent", role: .sent),
            ],
            "a3": [Mailbox(id: "f9", accountId: "a3", path: "INBOX", name: "INBOX", role: .inbox)],
        ]
        let messages = [
            MessageSummary(
                id: "m1", accountId: "a1", subject: "Réunion de jeudi", fromName: "Camille Rochat",
                fromEmail: "camille.rochat@example.org", date: now.addingTimeInterval(-hour),
                snippet: "Bonjour, je vous propose de décaler à 14 h…", isRead: false, hasAttachments: true),
            MessageSummary(
                id: "m2", accountId: "a2", subject: "Votre relevé de novembre", fromName: "Banque Exemple",
                fromEmail: "info@example.net", date: now.addingTimeInterval(-2 * hour),
                snippet: "Votre relevé est disponible dans l'e-banking.", isRead: false),
            MessageSummary(
                id: "m3", accountId: "a1", subject: "Re: Photos du week-end", fromName: "Léa Martin",
                fromEmail: "lea.martin@example.org", date: now.addingTimeInterval(-3 * hour),
                snippet: "Merci ! Je vous envoie le reste ce soir.", isRead: true, isStarred: true,
                replyMarks: ReplyMarks(answered: true)),
            MessageSummary(
                id: "m4", accountId: "a3", subject: "[selfhostr/plimail] PR #430 prête", fromName: "GitHub",
                fromEmail: "notifications@example.com", date: now.addingTimeInterval(-26 * hour),
                snippet: nil, isRead: true),
            MessageSummary(
                id: "m5", accountId: "a1", subject: "Contrat QR code poussé", fromName: "Mathieu",
                fromEmail: "mathieu@example.org", date: now.addingTimeInterval(-80 * hour), snippet: nil, isRead: true),
        ]
        let detail = MessageDetail(
            id: "m1", accountId: "a1", accountEmail: "alex@example.org", folder: "INBOX", messageId: "<m1@example.org>",
            subject: "Réunion de jeudi", from: MailAddress(name: "Camille Rochat", email: "camille.rochat@example.org"),
            to: [MailAddress(name: "Alex Martin", email: "alex@example.org")], date: now.addingTimeInterval(-hour),
            isRead: true)
        let body = MessageBody(
            html: "<p>Bonjour,</p><p>Je vous propose de décaler la réunion de jeudi à 14 h, salle 2. Le plan est en "
                + "pièce jointe.</p><p>Bonne journée,<br>Camille</p>",
            text: nil,
            attachments: [Attachment(part: "2", filename: "Plan-salle-2.pdf", type: "application/pdf", size: 188_416)],
            remoteImagesBlocked: true, trackers: TrackerCount(total: 2, pixels: 1, links: 1))
        let calendars = [
            CalendarInfo(
                id: "c1", accountId: "k", name: "Travail", color: "#7da9ff",
                eventColors: ["#4b6bff", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"]),
            CalendarInfo(
                id: "c2", accountId: "k", name: "Réunions", color: "#f2b033",
                eventColors: ["#4b6bff", "#f2b033", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"]),
            CalendarInfo(
                id: "c3", accountId: "k", name: "Sport", color: "#2fd17c",
                eventColors: ["#4b6bff", "#2fd17c", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"]),
        ]
        let events = [
            CalendarEvent(
                id: "e1", eventId: "e1", calendarId: "c1", summary: "Point hebdo", location: "Visio",
                start: today.addingTimeInterval(9 * hour), end: today.addingTimeInterval(9.5 * hour)),
            CalendarEvent(
                id: "e2", eventId: "e2", calendarId: "c2", summary: "Réunion de jeudi (déplacée)", location: "Salle 2",
                start: today.addingTimeInterval(14 * hour), end: today.addingTimeInterval(15 * hour), awaitsAnswer: true),
            CalendarEvent(
                id: "e3", eventId: "e3", calendarId: "c3", summary: "Sport",
                start: today.addingTimeInterval(18.5 * hour), end: today.addingTimeInterval(19.5 * hour), color: "#ff7ab8"),
            CalendarEvent(
                id: "e4", eventId: "e4", calendarId: "c1", summary: "Revue du trimestre",
                start: today.addingTimeInterval(33 * hour), end: today.addingTimeInterval(34 * hour)),
        ]
        let contacts = [
            Contact(id: "p1", name: "Camille Rochat", email: "camille.rochat@example.org", phones: ["+41 79 123 45 67"]),
            Contact(id: "p2", name: "Claire Dubois", email: "claire@example.org"),
            Contact(id: "p3", name: "Léa Martin", email: "lea.martin@example.org", organization: "Atelier Martin"),
            Contact(id: "p4", name: "Louis Favre", email: "louis@example.org"),
            Contact(id: "p5", name: "Mathieu", email: "mathieu@example.org", isCollected: true),
        ]
        let sessions = [
            DeviceSession(
                id: "s1", isCurrent: true, lastSeen: now, userAgent: "Plimail/0.1 CFNetwork Darwin iPhone", ip: nil),
            DeviceSession(
                id: "s2", isCurrent: false, lastSeen: now.addingTimeInterval(-20 * hour),
                userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", ip: "192.0.2.11"),
        ]
        return SampleData(
            accounts: accounts, mailboxes: mailboxes, messages: messages, detail: detail, body: body,
            calendars: calendars, events: events, contacts: contacts, sessions: sessions)
    }()
}

extension View {
    /// The environment of the signed-in screens, on the example data.
    @MainActor func previewEnvironment() -> some View {
        let sample = SampleData.preview
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore())
        return environment(AppModel(defaults: UserDefaults(suiteName: "plimail.preview") ?? .standard, store: InMemoryCredentialStore()))
            .environment(MailStore(client: client, user: sample.user, sample: sample))
            .preferredColorScheme(.dark)
    }
}
