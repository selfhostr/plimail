import Foundation
import Testing

@testable import PlimailWidgetData

private let base = Date(timeIntervalSince1970: 1_800_000_000)

private func event(_ id: String, start: Double, end: Double, allDay: Bool = false) -> WidgetSnapshot.Event {
    WidgetSnapshot.Event(
        id: id, title: id, location: nil, start: base.addingTimeInterval(start * 60),
        end: base.addingTimeInterval(end * 60), allDay: allDay, color: nil)
}

private func snapshot(hidesContent: Bool = false) -> WidgetSnapshot {
    WidgetSnapshot(
        updatedAt: base,
        events: [event("later", start: 120, end: 180), event("now", start: -30, end: 30), event("past", start: -90, end: -60)],
        hidesContent: hidesContent)
}

@Suite struct Lists {
    @Test func upcomingDropsWhatIsOverAndKeepsWhatIsUnderWay() {
        let shot = snapshot()
        #expect(shot.upcoming(at: base, limit: 5).map(\.id) == ["now", "later"])
        #expect(
            shot.agendaChanges(after: base, limit: 5)
                == [base.addingTimeInterval(1800), base.addingTimeInterval(7200), base.addingTimeInterval(10_800)])
    }

    @Test func hiddenContentKeepsTheEventsOut() {
        let shot = snapshot(hidesContent: true)
        #expect(shot.events == nil)
        #expect(shot.calendars == nil)
    }
}

@Suite struct OlderSnapshots {
    @Test func aSnapshotOfTheBuildWithTheMailAndTaskWidgetsStillReads() throws {
        // Written by a build that still had "Non lus", "Derniers mails" and "Tâches": those keys are left aside.
        let old = #"{"version":1,"updatedAt":0,"#
            + ##""accounts":[{"id":"a","name":"Personnel","email":"alex@example.org","color":"#7da9ff","##
            + #""inboxPath":"INBOX","unread":3}],"#
            + #""messages":[{"id":"m","accountId":"a","sender":"S","subject":"O","date":0}],"#
            + #""events":[{"id":"e","title":"T","start":0,"end":3600,"allDay":false,"calendarId":"c"}],"#
            + #""calendars":[{"id":"c","name":"Travail","shared":false}],"#
            + #""todos":[{"id":"t","title":"T","dueIsDay":false}],"todosReadAt":0,"hidesContent":false,"pushed":["m"]}"#
        let shot = try JSONDecoder().decode(WidgetSnapshot.self, from: Data(old.utf8))
        #expect(shot.events?.map(\.id) == ["e"])
        #expect(shot.calendars?.map(\.name) == ["Travail"])
        #expect(!shot.hidesContent)
    }

    @Test func aSnapshotOfTheBuildBeforeTheAgendaStillReads() throws {
        let old = #"{"version":1,"updatedAt":0,"accounts":[],"messages":[],"hidesContent":true,"pushed":[]}"#
        let shot = try JSONDecoder().decode(WidgetSnapshot.self, from: Data(old.utf8))
        #expect(shot.events == nil)
        #expect(shot.hidesContent)
    }

    @Test func whatIsWrittenNoLongerCarriesMailOrTasks() throws {
        let json = try #require(String(data: JSONEncoder().encode(snapshot()), encoding: .utf8))
        for key in ["accounts", "messages", "todos", "todosReadAt", "pushed"] {
            #expect(!json.contains("\"\(key)\""), "\(key)")
        }
    }
}

@Suite struct Privacy {
    @Test func hidingTheContentKeepsOnlyTheDate() {
        let shot = snapshot()
        let hidden = shot.withoutContent()
        #expect(hidden.hidesContent)
        #expect(hidden.events == nil && hidden.calendars == nil)
        #expect(hidden.updatedAt == shot.updatedAt)
    }

    @Test func theWidgetsShowTheirContentUntilTheUserHidesIt() {
        let name = "plimail-tests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defer { defaults.removePersistentDomain(forName: name) }
        #expect(!WidgetPrivacy.hidesContent(in: defaults))
        WidgetPrivacy.setHidesContent(true, in: defaults)
        #expect(WidgetPrivacy.hidesContent(in: defaults))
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
        #expect(WidgetLink(url: WidgetLink.agenda.url) == .agenda)
        #expect(WidgetLink(url: URL(string: "PLIMAIL-WIDGET://Agenda")!) == .agenda)
    }

    @Test func refusesAnythingElse() {
        #expect(WidgetLink(url: URL(string: "plimail-widget://agenda/x")!) == nil)
        #expect(WidgetLink(url: URL(string: "plimail-widget://inbox")!) == nil)
        #expect(WidgetLink(url: URL(string: "plimail-widget://message/a/b")!) == nil)
        #expect(WidgetLink(url: URL(string: "https://agenda")!) == nil)
        #expect(WidgetLink(url: URL(string: "plimail-widget://settings")!) == nil)
    }
}
