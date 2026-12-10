import Foundation
import Testing

@testable import PlimailWidgetData

private let personal = "3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11"
private let work = "7a1d9c34-2e5f-4b8a-a3c6-0f9e8d7c6b52"
private let base = Date(timeIntervalSince1970: 1_800_000_000)

private func message(_ id: String, _ account: String, minutes: Double) -> WidgetSnapshot.Message {
    WidgetSnapshot.Message(
        id: id, accountId: account, sender: "S \(id)", subject: "O \(id)", date: base.addingTimeInterval(minutes * 60))
}

private func event(_ id: String, start: Double, end: Double, allDay: Bool = false) -> WidgetSnapshot.Event {
    WidgetSnapshot.Event(
        id: id, title: id, location: nil, start: base.addingTimeInterval(start * 60),
        end: base.addingTimeInterval(end * 60), allDay: allDay, color: nil)
}

private func snapshot(personalUnread: Int? = 3, workUnread: Int? = 1, hidesContent: Bool = false) -> WidgetSnapshot {
    WidgetSnapshot(
        updatedAt: base,
        accounts: [
            .init(id: personal, name: "Personnel", email: "alex@example.org", color: "#7da9ff", inboxPath: "INBOX",
                  unread: personalUnread),
            .init(id: work, name: "Travail", email: "alex@work.example", color: "#f2b033", inboxPath: "INBOX",
                  unread: workUnread),
        ],
        messages: [message("a", personal, minutes: -10), message("b", work, minutes: -5), message("c", personal, minutes: -60)],
        events: [event("later", start: 120, end: 180), event("now", start: -30, end: 30), event("past", start: -90, end: -60)],
        hidesContent: hidesContent)
}

@Suite struct Counts {
    @Test func allInboxesAddUpAndOneAccountIsItsOwn() {
        let shot = snapshot()
        #expect(shot.unread(accountId: nil) == 4)
        #expect(shot.unread(accountId: work.uppercased()) == 1)
        #expect(shot.unread(accountId: "a0000000-0000-4000-8000-000000000000") == nil)
    }

    @Test func anUnknownCountIsLeftOutAndNoneKnownIsNil() {
        #expect(snapshot(workUnread: nil).unread(accountId: nil) == 3)
        #expect(snapshot(personalUnread: nil, workUnread: nil).unread(accountId: nil) == nil)
    }
}

@Suite struct Lists {
    @Test func latestIsNewestFirstForOneOrEveryAccount() {
        let shot = snapshot()
        #expect(shot.latest(accountId: nil, limit: 2).map(\.id) == ["b", "a"])
        #expect(shot.latest(accountId: personal, limit: 5).map(\.id) == ["a", "c"])
    }

    @Test func upcomingDropsWhatIsOverAndKeepsWhatIsUnderWay() {
        let shot = snapshot()
        #expect(shot.upcoming(at: base, limit: 5).map(\.id) == ["now", "later"])
        #expect(shot.agendaChanges(after: base, limit: 5) == [base.addingTimeInterval(1800), base.addingTimeInterval(10_800)])
    }

    @Test func aPinKeepsSendersSubjectsAndEventsOut() {
        let shot = snapshot(hidesContent: true)
        #expect(shot.messages.isEmpty)
        #expect(shot.events == nil)
        #expect(shot.unread(accountId: nil) == 4)
    }
}

@Suite struct NewMail {
    @Test func aPushRaisesTheCountToItsTotalAndPutsTheMessageFirst() {
        var shot = snapshot()
        let id = "C1A2FFFF-0000-4000-8000-000000000001"
        shot.recordNewMail(
            accountId: work, folder: "INBOX", count: 1, unreadTotal: 6, messageId: id, sender: " Sophie ",
            subject: "Devis", at: base)
        #expect(shot.unread(accountId: work) == 3)
        #expect(shot.unread(accountId: nil) == 6)
        #expect(shot.latest(accountId: nil, limit: 1).first == WidgetSnapshot.Message(
            id: id.lowercased(), accountId: work, sender: "Sophie", subject: "Devis", date: base))
        #expect(shot.updatedAt == base)
    }

    @Test func withoutATotalTheCountGoesUpByThePushCount() {
        var shot = snapshot(workUnread: nil)
        shot.recordNewMail(
            accountId: personal, folder: "INBOX", count: 2, unreadTotal: 9, messageId: "m1", sender: nil, subject: nil,
            at: base)
        #expect(shot.unread(accountId: personal) == 5)
        // Nothing to show of it: no preview.
        #expect(shot.messages.count == 3)
    }

    @Test func aPushSeenBeforeOrForAnotherFolderChangesNothing() {
        var shot = snapshot()
        shot.recordNewMail(
            accountId: personal, folder: "INBOX", count: 1, unreadTotal: nil, messageId: "m1", sender: "A", subject: "B",
            at: base)
        let once = shot
        shot.recordNewMail(
            accountId: personal, folder: "INBOX", count: 1, unreadTotal: nil, messageId: "M1", sender: "A", subject: "B",
            at: base.addingTimeInterval(5))
        #expect(shot == once)
        shot.recordNewMail(
            accountId: personal, folder: "Newsletters", count: 1, unreadTotal: nil, messageId: "m2", sender: "A",
            subject: "B", at: base)
        #expect(shot == once)
    }

    @Test func aPinKeepsThePushedSenderOut() {
        var shot = snapshot(hidesContent: true)
        shot.recordNewMail(
            accountId: personal, folder: "INBOX", count: 1, unreadTotal: nil, messageId: "m1", sender: "A", subject: "B",
            at: base)
        #expect(shot.messages.isEmpty)
        #expect(shot.unread(accountId: personal) == 4)
    }

    @Test func eachAccountKeepsFiveMessages() {
        var shot = snapshot()
        for n in 0..<7 {
            shot.recordNewMail(
                accountId: personal, folder: "INBOX", count: 1, unreadTotal: nil, messageId: "p\(n)", sender: "A",
                subject: "B", at: base.addingTimeInterval(Double(n)))
        }
        #expect(shot.messages.filter { $0.accountId == personal }.count == WidgetSnapshot.messagesPerAccount)
        #expect(shot.messages.filter { $0.accountId == work }.count == 1)
        #expect(shot.latest(accountId: nil, limit: 1).first?.id == "p6")
    }
}

@Suite struct Store {
    @Test func savesLoadsAndClears() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = WidgetSnapshotStore(fileURL: directory.appendingPathComponent(WidgetSnapshotStore.fileName))
        #expect(store.load() == nil)
        try store.save(snapshot())
        #expect(store.load() == snapshot())
        store.clear()
        #expect(store.load() == nil)
    }

    @Test func anotherVersionIsNotRead() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = WidgetSnapshotStore(fileURL: directory.appendingPathComponent(WidgetSnapshotStore.fileName))
        var shot = snapshot()
        shot.version = WidgetSnapshot.currentVersion + 1
        try store.save(shot)
        #expect(store.load() == nil)
    }

    @Test func withoutAnAppGroupNothingIsWritten() throws {
        let store = WidgetSnapshotStore(appGroup: nil)
        #expect(!store.isAvailable)
        try store.save(snapshot())
        #expect(store.load() == nil)
    }
}

@Suite struct Links {
    @Test func roundTrips() {
        let link = WidgetLink.message(accountId: personal, messageId: "c1a20001-0000-4000-8000-000000000001")
        #expect(WidgetLink(url: link.url) == link)
        #expect(WidgetLink(url: WidgetLink.inbox.url) == .inbox)
        #expect(WidgetLink(url: WidgetLink.agenda.url) == .agenda)
    }

    @Test func refusesWhatIsNotAUUIDOrNotItsScheme() {
        #expect(WidgetLink(url: URL(string: "plimail-widget://message/\(personal)/../../admin")!) == nil)
        #expect(WidgetLink(url: URL(string: "plimail-widget://message/\(personal)/abc")!) == nil)
        #expect(WidgetLink(url: URL(string: "https://inbox")!) == nil)
        #expect(WidgetLink(url: URL(string: "plimail-widget://settings")!) == nil)
        #expect(WidgetLink.message(message("not-a-uuid", personal, minutes: 0)) == nil)
    }

    @Test func messageLinksAreLowercased() {
        let upper = WidgetSnapshot.Message(
            id: "C1A20001-0000-4000-8000-000000000001", accountId: personal.uppercased(), sender: "", subject: "",
            date: nil)
        #expect(WidgetLink.message(upper) == .message(accountId: personal, messageId: upper.id.lowercased()))
    }
}
