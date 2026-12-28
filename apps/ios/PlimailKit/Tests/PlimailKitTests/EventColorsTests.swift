import Foundation
import PlimailKitTesting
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

private let travail = "cc000001-0000-4000-8000-000000000001"
private let sport = "cc000003-0000-4000-8000-000000000003"

@Suite struct EventColorDecoding {
    @Test func calendarsCarryTheColoursTheyOffer() throws {
        let json = """
            [{"id": "a", "eventColors": ["#4B6BFF", "#ef5b5b", "red", 3]},
             {"id": "b", "eventColors": []},
             {"id": "c"}]
            """
        let signals = EventColorSignals.parse(Data(json.utf8), operationID: "calendar_listCalendars")
        #expect(signals.eventColors["a"] == ["#4b6bff", "#ef5b5b"])
        #expect(signals.eventColors["b"] == [])
        // A server from before event colours: nothing to offer.
        #expect(signals.eventColors["c"] == nil)
    }

    @Test func occurrencesCarryTheirOwnColour() throws {
        let json = """
            {"events": [{"id": "o1", "color": "#FF7AB8"}, {"id": "o2", "color": null}, {"id": "o3"},
                        {"id": "o4", "color": "olive"}]}
            """
        let signals = EventColorSignals.parse(Data(json.utf8), operationID: "calendar_listEvents")
        #expect(signals.colors == ["o1": "#ff7ab8"])
    }

    @Test func anUnreadableAnswerSaysNothing() {
        #expect(EventColorSignals.parse(Data("not json".utf8), operationID: "calendar_listEvents") == EventColorSignals())
        #expect(EventColorSignals.parse(Data("{}".utf8), operationID: "calendar_listCalendars") == EventColorSignals())
        #expect(EventColorSignals.parse(Data("[]".utf8), operationID: "mail_getMessage") == EventColorSignals())
    }

    @Test func theClientReadsThemBesideTheGeneratedDecoding() async throws {
        let (client, _) = try await signedIn()
        let calendars = try await client.calendars()
        let work = try #require(calendars.first { $0.id == travail })
        #expect(work.eventColors == ["#4b6bff", "#ef5b5b", "#a36bff", "#2cc4d6", "#ff7ab8", "#c9cdd3"])
        let start = Date(timeIntervalSince1970: 1_764_720_000)
        let events = try await client.events(from: start, to: start.addingTimeInterval(7 * 86400))
        let sportEvent = try #require(events.first { $0.summary == "Sport" })
        #expect(sportEvent.color == "#ff7ab8")
        #expect(sportEvent.displayColor(in: calendars) == "#ff7ab8")
        let weekly = try #require(events.first { $0.summary == "Point hebdo" })
        #expect(weekly.color == nil)
        #expect(weekly.displayColor(in: calendars) == "#7da9ff")
    }

    @Test func paletteNamesForVoiceOver() {
        #expect(EventPalette.name(of: "#4B6BFF") == "Bleu")
        #expect(EventPalette.name(of: "#808000") == "Couleur #808000")
        #expect(EventPalette.colors.count == 8)
    }
}

@Suite struct EventColorWriting {
    @Test func theEditorsChoiceMakesTheChange() {
        typealias Change = NewEvent.ColorChange
        // A server without event colours: nothing is ever sent.
        #expect(Change.between(original: "#ff7ab8", chosen: nil, isNew: false, offered: false) == .unchanged)
        #expect(Change.between(original: nil, chosen: nil, isNew: true, offered: true) == .unchanged)
        #expect(Change.between(original: nil, chosen: "#EF5B5B", isNew: true, offered: true) == .color("#ef5b5b"))
        #expect(Change.between(original: "#ef5b5b", chosen: "#ef5b5b", isNew: false, offered: true) == .unchanged)
        #expect(Change.between(original: "#ef5b5b", chosen: nil, isNew: false, offered: true) == .calendar)
        #expect(Change.between(original: nil, chosen: "#4b6bff", isNew: false, offered: true) == .color("#4b6bff"))
    }

    @Test func theChangeIsWrittenIntoTheJSON() throws {
        let body = Data(#"{"summary":"Dîner","allDay":false}"#.utf8)
        #expect(NewEvent.ColorChange.unchanged.applied(to: body) == body)
        let reset = try #require(
            try JSONSerialization.jsonObject(with: NewEvent.ColorChange.calendar.applied(to: body)) as? [String: Any])
        #expect(reset["color"] is NSNull)
        #expect(reset["summary"] as? String == "Dîner")
        #expect(reset["allDay"] as? Bool == false)
        let colored = try #require(
            try JSONSerialization.jsonObject(with: NewEvent.ColorChange.color("#a36bff").applied(to: body))
                as? [String: Any])
        #expect(colored["color"] as? String == "#a36bff")
        #expect(NewEvent.ColorChange.color("#a36bff").applied(to: Data("[]".utf8)) == Data("[]".utf8))
    }

    @Test func createSendsTheColourAndNothingForTheCalendars() async throws {
        let (client, transport) = try await signedIn()
        let start = Date(timeIntervalSince1970: 1_796_000_000)
        try await client.create(
            NewEvent(calendarId: sport, summary: "Course", allDay: false, start: start, end: start, colorChange: .color("#ff7ab8")))
        #expect(transport.lastBody?["color"] as? String == "#ff7ab8")
        #expect(transport.lastBody?["summary"] as? String == "Course")
        // On a new event null and absent are the same: the calendar's colour sends nothing.
        try await client.create(
            NewEvent(calendarId: sport, summary: "Course", allDay: false, start: start, end: start, colorChange: .calendar))
        #expect(transport.lastBody?.keys.contains("color") == false)
        try await client.create(NewEvent(calendarId: sport, summary: "Course", allDay: false, start: start, end: start))
        #expect(transport.lastBody?.keys.contains("color") == false)
    }

    @Test func updateSendsNullForTheCalendarsColour() async throws {
        let (client, transport) = try await signedIn()
        let event = NewEvent(
            calendarId: travail, summary: "Dîner", allDay: false, start: Date(timeIntervalSince1970: 0),
            end: Date(timeIntervalSince1970: 3600), colorChange: .calendar)
        // The fixture server does not know the route: what matters is the request that goes out.
        _ = try? await client.update(eventId: "e1", event)
        #expect(transport.requests.last?.path == "/api/calendar/events/e1")
        #expect(transport.lastBody?["color"] is NSNull)
        var recolored = event
        recolored.colorChange = .color("#2cc4d6")
        _ = try? await client.update(eventId: "e1", recolored)
        #expect(transport.lastBody?["color"] as? String == "#2cc4d6")
        recolored.colorChange = .unchanged
        _ = try? await client.update(eventId: "e1", recolored)
        #expect(transport.lastBody?.keys.contains("color") == false)
    }

    @Test func aColourTheCalendarDoesNotOfferIsRefused() async throws {
        let (client, _) = try await signedIn()
        let start = Date(timeIntervalSince1970: 1_796_000_000)
        // Réunions' yellow is not offered to Travail.
        let event = NewEvent(
            calendarId: travail, summary: "Point", allDay: false, start: start, end: start, colorChange: .color("#f2b033"))
        await #expect(
            throws: PlimailError.rejected(PlimailError.colorUnavailable, message: "This colour is not available for this calendar")
        ) {
            try await client.create(event)
        }
        #expect(PlimailError.rejected(PlimailError.colorUnavailable, message: nil).isColorUnavailable)
        #expect(!PlimailError.rejected("badRequest", message: nil).isColorUnavailable)
    }
}
