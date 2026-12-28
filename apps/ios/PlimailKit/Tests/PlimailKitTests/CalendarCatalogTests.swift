import Foundation
import Testing

@testable import PlimailKit

@Suite struct CalendarCatalogTests {
    private func calendar(
        _ id: String, account: String = "a1", accountName: String = "Perso", name: String, visible: Bool = true,
        ignored: Bool = false, subscription: Bool = false, displayName: String? = nil
    ) -> String {
        let display = displayName.map { "\"\($0)\"" } ?? "null"
        return """
            {"id":"\(id)","accountId":"\(account)","accountName":"\(accountName)","name":"\(name)",
            "serverName":"\(name)","displayName":\(display),"ignored":\(ignored),"color":"#7da9ff",
            "visible":\(visible),"readOnly":\(subscription)\(subscription ? ",\"subscription\":{\"host\":\"x.org\"}" : "")}
            """
    }

    private func share(_ id: String, calendarId: String, owner: String? = "Camille", status: String = "active") -> String {
        let ownerName = owner.map { "\"\($0)\"" } ?? "null"
        return """
            {"id":"\(id)","calendarId":"\(calendarId)","name":"Famille","color":"#f2b033","ownerName":\(ownerName),
            "ownerEmail":"camille@example.org","permission":"read","status":"\(status)"}
            """
    }

    private func entries(_ calendars: [String], shares: [String] = []) throws -> [CalendarEntry] {
        try CalendarCatalog.entries(
            calendars: Data("[\(calendars.joined(separator: ","))]".utf8),
            shared: Data("{\"calendars\":[\(shares.joined(separator: ","))]}".utf8))
    }

    @Test func hiddenCalendarsAreKeptAndIgnoredOnesLeftOut() throws {
        let list = try entries([
            calendar("c1", name: "Travail"), calendar("c2", name: "Sport", visible: false),
            calendar("c3", name: "Vieux", ignored: true),
        ])
        #expect(list.map(\.id) == ["c1", "c2"])
        #expect(list.map(\.visible) == [true, false])
        #expect(list.allSatisfy { $0.kind == .own && $0.canToggle })
    }

    @Test func theNameIsTheDisplayNameThenTheServerName() throws {
        let list = try entries([calendar("c1", name: "Travail", displayName: "Boulot"), calendar("c2", name: "Sport")])
        #expect(list.map(\.name) == ["Boulot", "Sport"])
    }

    @Test func aSharedCalendarComesFromTheShareWithItsOwner() throws {
        // The list of calendars holds the accepted share under the owner's name; it is shown once, as a share.
        let list = try entries(
            [calendar("c1", name: "Travail"), calendar("c9", account: "s1", accountName: "Camille", name: "Famille")],
            shares: [share("s1", calendarId: "c9"), share("s2", calendarId: "c10", owner: nil, status: "pending")])
        #expect(list.map(\.id) == ["c1", "c9", "c10"])
        let shared = list.filter { $0.kind == .shared }
        #expect(shared.map(\.owner) == ["Camille", "camille@example.org"])
        #expect(shared.map(\.shareId) == ["s1", "s2"])
        #expect(shared.map(\.pending) == [false, true])
        #expect(shared.allSatisfy { !$0.canToggle && $0.readOnly })
    }

    @Test func groupsFollowTheAccountsThenSubscriptionsThenShares() throws {
        let list = try entries(
            [
                calendar("c1", name: "Travail"), calendar("c2", account: "a2", accountName: "Pro", name: "Clients"),
                calendar("c3", name: "Sport"), calendar("c4", account: "u1", accountName: "Fériés", name: "Fériés", subscription: true),
            ],
            shares: [share("s1", calendarId: "c9")])
        let groups = CalendarCatalog.groups(list)
        #expect(groups.map(\.title) == ["Perso", "Pro", "Abonnements", "Partagés avec moi"])
        #expect(groups[0].entries.map(\.id) == ["c1", "c3"])
        #expect(groups[2].entries.map(\.kind) == [.subscription])
    }

    @Test func noCalendarsNoGroups() throws {
        #expect(CalendarCatalog.groups(try entries([])).isEmpty)
    }
}
