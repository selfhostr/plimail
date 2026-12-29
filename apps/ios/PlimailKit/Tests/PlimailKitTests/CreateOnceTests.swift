import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing

@testable import PlimailKit

/// A server that keeps the events and contacts it makes, with the keys of specs/api/calendar.md#create-keys, and loses its first
/// `lose` answers to a creation.
final class CreatingServer: ClientTransport, @unchecked Sendable {
    /// What an update gets, which then changes nothing.
    enum Refusal { case lost, refused(code: String?) }

    private struct Row {
        var id: String
        var content: Data
    }

    private let lock = NSLock()
    private var rows: [String: Row] = [:]
    private var made = 0
    private var stored: [String: [String: Any]] = [:]
    private var keysSent: [String?] = []
    private var routes: [String] = []
    private var losses: Int
    private var updateLosses: Int
    private var refusals: [Refusal]
    /// The status of the creations that are not made; nil: they are.
    private let status: Int?
    /// What `auth.me` says at each question, the last one from then on.
    private var takesKeys: [Bool]
    private var reminders: [String: Int] = [:]
    /// The app is killed there: the request arrives (`after`) or not (`before`), and nothing of that run goes through any more. A
    /// creation: the one that follows a delete.
    enum Kill { case before(String), after(String) }
    private var kill: Kill?
    private func isKilled(at operation: String) -> Bool { operation != "calendar_createEvent" || routes.contains("calendar_deleteEvent") }
    private var isDown = false
    /// The status of the creations from now on.
    private var refusal: Int?
    /// The events are there, and a question about their reminders says 404.
    private var hidesReminders = false

    init(lose: Int = 0, loseUpdates: Int = 0, firstUpdates: [Refusal] = [], status: Int? = nil, takesKeys: [Bool] = [true]) {
        losses = lose
        updateLosses = loseUpdates
        refusals = firstUpdates
        self.status = status
        self.takesKeys = takesKeys
    }

    var items: [String: [String: Any]] { lock.withLock { stored } }
    var keys: [String?] { lock.withLock { keysSent } }
    var asked: [String] { lock.withLock { routes } }

    /// How many were made in all: each one told its guests.
    var madeCount: Int { lock.withLock { made } }
    func remindersCount(_ id: String) -> Int? { lock.withLock { reminders[id] } }
    func killApp(_ kill: Kill) { lock.withLock { self.kill = kill } }
    /// No network, or one again.
    func setDown(_ down: Bool) { lock.withLock { (isDown, kill) = (down, nil) } }
    func refuseCreations(_ status: Int?) { lock.withLock { refusal = status } }
    func setTakesKeys(_ takes: Bool) { lock.withLock { takesKeys = [takes] } }
    func hideReminders() { lock.withLock { hidesReminders = true } }

    func deleteAll() { lock.withLock { stored = [:] } }

    /// The same things under other ids, as after a sync.
    func renumber() {
        lock.withLock {
            for (key, row) in rows {
                let id = row.id + "-bis"
                stored[id] = stored.removeValue(forKey: row.id)
                rows[key]?.id = id
            }
        }
    }

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        var data = Data()
        if let body { data = try await Data(collecting: body, upTo: 1 << 20) }
        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        let header = request.headerFields[HTTPField.Name("X-Idempotency-Key")!]
        let id = request.path?.split(separator: "?").first?.split(separator: "/").last.map(String.init) ?? ""
        return try lock.withLock {
            let isAtKill: Bool = isKilled(at: operationID)
            if case .before(operationID)? = kill, isAtKill { isDown = true }
            if isDown { throw URLError(.notConnectedToInternet) }
            routes.append(operationID)
            let answer = try answer(operationID, request, json, data, header, id)
            if case .after(operationID)? = kill, isAtKill {
                isDown = true
                throw URLError(.networkConnectionLost)
            }
            return answer
        }
    }

    private func answer(_ operationID: String, _ request: HTTPRequest, _ json: [String: Any], _ data: Data, _ header: String?, _ id: String)
        throws -> (HTTPResponse, HTTPBody?)
    {
        let event = request.path?.split(separator: "/").dropLast().last.map(String.init) ?? ""
        switch operationID {
        case "calendar_getEventReminders":
            if stored[event] == nil || hidesReminders { return try Self.answer(404, ["error": "Event not found"]) }
            return try Self.answer(200, ["reminders": []])
        case "calendar_setEventReminders":
            reminders[event] = (json["reminders"] as? [Any])?.count
            return try Self.answer(200, ["ok": true])
        case "auth_me":
            let takes = takesKeys.count > 1 ? takesKeys.removeFirst() : takesKeys[0]
            var user = Self.user
            if takes { user["createKeys"] = true }
            return try Self.answer(200, ["user": user])
        case "calendar_createEvent", "contacts_create":
            keysSent.append(header)
            let answer = try create(json, data: data, key: header, isEvent: operationID == "calendar_createEvent")
            if losses > 0 {
                losses -= 1
                throw URLError(.networkConnectionLost)
            }
            return answer
        case "calendar_updateEvent", "contacts_update":
            if !refusals.isEmpty {
                switch refusals.removeFirst() {
                case .lost: throw URLError(.networkConnectionLost)
                case .refused(let code): return try Self.answer(400, code.map { ["error": "x", "code": $0] } ?? ["error": "x"])
                }
            }
            guard var item = stored[id] else { return try Self.answer(404, ["error": "Not found"]) }
            if let calendar = json["calendarId"] as? String, calendar == "other", item["calendarId"] as? String != "other" {
                return try Self.answer(400, ["error": "x", "code": "other_account"])
            }
            item.merge(json) { _, new in new }
            stored[id] = item
            if updateLosses > 0 {
                updateLosses -= 1
                throw URLError(.networkConnectionLost)
            }
            return try Self.answer(200, operationID == "contacts_update" ? Self.contact(id, item) : ["ok": true])
        case "calendar_deleteEvent":
            stored[id] = nil
            return try Self.answer(200, ["ok": true])
        default:
            return try Self.answer(404, ["error": "Not found"])
        }
    }

    private func create(_ json: [String: Any], data: Data, key: String?, isEvent: Bool) throws -> (HTTPResponse, HTTPBody?) {
        if let status = refusal ?? status { return try Self.answer(status, ["error": "x"]) }
        let content = try JSONSerialization.data(withJSONObject: json, options: .sortedKeys)
        let success = { (id: String) in
            try Self.answer(isEvent ? 200 : 201, isEvent ? ["ok": true, "eventId": id] : Self.contact(id, json))
        }
        if let key, let row = rows[key] {
            if stored[row.id] == nil { return try Self.answer(409, ["error": "x", "code": "create_gone"]) }
            if row.content != content { return try Self.answer(409, ["error": "x", "code": "create_changed", "id": row.id]) }
            return try success(row.id)
        }
        made += 1
        let id = "item-\(made)"
        stored[id] = json
        if let key { rows[key] = Row(id: id, content: content) }
        return try success(id)
    }

    private static var user: [String: Any] { [
        "id": "u1", "username": "alex", "displayName": "Alex", "avatar": NSNull(), "avatarColor": 0, "isAdmin": false,
        "totpEnabled": false, "hasPassword": true, "hasLockPin": false, "lockPinLength": NSNull(), "locked": false,
    ] }

    private static func contact(_ id: String, _ json: [String: Any]) -> [String: Any] {
        [
            "id": id, "uid": "u", "display_name": json["displayName"] ?? NSNull(), "first_name": NSNull(), "last_name": NSNull(),
            "primary_email": NSNull(), "emails": json["emails"] ?? [], "phones": json["phones"] ?? [],
            "organization": json["organization"] ?? NSNull(), "notes": NSNull(), "is_auto": false, "send_count": 0,
            "last_sent": NSNull(), "etag": NSNull(), "created_at": "2026-01-01T00:00:00.000Z", "updated_at": "2026-01-01T00:00:00.000Z",
        ]
    }

    private static func answer(_ status: Int, _ json: [String: Any]) throws -> (HTTPResponse, HTTPBody?) {
        let body = try JSONSerialization.data(withJSONObject: json)
        return (HTTPResponse(status: .init(code: status), headerFields: [.contentType: "application/json"]), HTTPBody(body))
    }
}

@MainActor
private func client(_ server: CreatingServer) -> PlimailClient {
    PlimailClient(serverURL: URL(string: "https://mail.example.com")!, store: InMemoryCredentialStore(), transport: server)
}

private let short: [Duration] = [.milliseconds(1), .milliseconds(1)]

@MainActor
private func events(_ server: CreatingServer) -> CreateOnce<NewEvent, MadeEvent> {
    CreateOnce(steps: client(server).eventSteps(), pauses: short)
}

private func event(_ summary: String, in calendar: String = "work", color: NewEvent.ColorChange = .unchanged) -> NewEvent {
    let start = Date(timeIntervalSince1970: 1_796_000_000)
    let end = start.addingTimeInterval(3600)
    return NewEvent(calendarId: calendar, summary: summary, allDay: false, start: start, end: end, colorChange: color)
}

@MainActor
@Suite struct CreateOnceTests {
    @Test func aLostAnswerIsAskedAgainWithTheSameKeyAndMakesOneEvent() async throws {
        let server = CreatingServer(lose: 2)
        let id = try await events(server).save(event("Café")).id
        #expect(id == "item-1")
        #expect(server.items.count == 1)
        #expect(server.keys.count == 3 && Set(server.keys).count == 1)
        let key = try #require(server.keys.first ?? nil)
        #expect(UUID(uuidString: key) != nil)
    }

    @Test func afterThreeTriesTheNextSaveBringsTheSameEventToTheForm() async throws {
        let server = CreatingServer(lose: 3)
        let creation = events(server)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café", color: .color("#ef5b5b"))) }
        #expect(server.keys.count == 3)
        let id = try await creation.save(event("Café noir", in: "home")).id
        #expect(id == "item-1")
        #expect(server.items.count == 1 && Set(server.keys).count == 1)
        #expect(server.items["item-1"]?["summary"] as? String == "Café noir")
        #expect(server.items["item-1"]?["calendarId"] as? String == "home")
        // The colour of the first try is taken off.
        #expect(server.items["item-1"]?["color"] is NSNull)
    }

    @Test func comingBackToTheFirstWordsAfterALostUpdateChangesTheEventAgain() async throws {
        let server = CreatingServer(lose: 3, loseUpdates: 3)
        let creation = events(server)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Thé", color: .color("#ef5b5b"))) }
        #expect(server.items["item-1"]?["summary"] as? String == "Thé")
        #expect(creation.mayBeThere)
        // The server would say « created » to this one: it is what the key made.
        let id = try await creation.save(event("Café")).id
        #expect(id == "item-1" && server.items.count == 1)
        #expect(server.items["item-1"]?["summary"] as? String == "Café")
        // The colour the lost update may have put is taken off.
        #expect(server.items["item-1"]?["color"] is NSNull)
        #expect(server.keys.count == 4)
    }

    @Test func aLostUpdateThenAnotherIdStillEndsByAnUpdate() async throws {
        let server = CreatingServer(lose: 3, loseUpdates: 3)
        let creation = events(server)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Thé")) }
        server.renumber()
        #expect(try await creation.save(event("Café")).id == "item-1-bis")
        #expect(server.items.count == 1)
        #expect(server.items["item-1-bis"]?["summary"] as? String == "Café")
    }

    @Test func aLostUpdateThenADeleteOrAnotherAccount() async throws {
        let server = CreatingServer(lose: 3, loseUpdates: 3)
        let creation = events(server)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Thé")) }
        #expect(try await creation.save(event("Café", in: "other")).id == "item-2")
        #expect(Array(server.items.keys) == ["item-2"])

        let second = CreatingServer(lose: 3, loseUpdates: 3)
        let other = events(second)
        await #expect(throws: CreateProblem.noAnswer) { try await other.save(event("Café")) }
        await #expect(throws: CreateProblem.noAnswer) { try await other.save(event("Thé")) }
        second.deleteAll()
        await #expect(throws: CreateProblem.gone) { try await other.save(event("Café")) }
        #expect(!other.mayBeThere)
        #expect(try await other.save(event("Café")).id == "item-2")
    }

    @Test func anotherAccountTakesANewEventAndTheFirstIsDeleted() async throws {
        let server = CreatingServer(lose: 3)
        let creation = events(server)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        let id = try await creation.save(event("Café", in: "other")).id
        #expect(id == "item-2")
        #expect(Array(server.items.keys) == ["item-2"])
        #expect(Set(server.keys).count == 2)
    }

    @Test func onlyTheCodeOfAnotherAccountDeletesTheEvent() async throws {
        // Lost on its way to the other account, then wanted again where it is, and refused for another reason.
        let server = CreatingServer(lose: 3, firstUpdates: [.lost, .lost, .lost, .refused(code: nil)])
        let creation = events(server)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café", in: "other")) }
        await #expect(throws: PlimailError.rejected("badRequest", message: "x")) { try await creation.save(event("Café")) }
        #expect(Array(server.items.keys) == ["item-1"])
        #expect(!server.asked.contains("calendar_deleteEvent"))
        #expect(creation.mayBeThere)

        // An older server says it without a code: nothing is deleted either.
        let older = CreatingServer(lose: 3, firstUpdates: [.refused(code: nil)])
        let second = events(older)
        await #expect(throws: CreateProblem.noAnswer) { try await second.save(event("Café")) }
        await #expect(throws: PlimailError.rejected("badRequest", message: "x")) { try await second.save(event("Café", in: "other")) }
        #expect(Array(older.items.keys) == ["item-1"])
    }

    /// How the creations sent after a delete end, the last one from then on; nil: as the server says.
    private func elsewhere(
        _ ends: [(any Error)?], removals: [(any Error)?] = [nil], takesKeys: @escaping @MainActor () -> Bool = { true }
    ) async throws -> (creation: CreateOnce<NewEvent, MadeEvent>, server: CreatingServer, keys: @MainActor () -> [String?]) {
        let server = CreatingServer(lose: 3)
        let real = client(server).eventSteps()
        var steps = real
        var isDeleted = false
        var keys: [String?] = []
        var asked = 0
        steps.takesKeys = { takesKeys() }
        steps.create = { event, key in
            if isDeleted, key != server.keys.first {
                keys.append(key)
                let end = ends[min(keys.count, ends.count) - 1]
                if let end { throw end }
            }
            return try await real.create(event, key)
        }
        steps.remove = { id in
            asked += 1
            let end = removals[min(asked, removals.count) - 1]
            // A delete whose answer is lost did arrive.
            try await real.remove(id)
            isDeleted = true
            if let end { throw end }
        }
        let creation = CreateOnce(steps: steps, pauses: short)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        return (creation, server, { keys })
    }
    private let offline = URLError(.notConnectedToInternet)
    private let cut = URLError(.networkConnectionLost)

    @Test func whatWasDeletedIsCreatedAgainByItselfWithOneKey() async throws {
        let (creation, server, keys) = try await elsewhere([offline, offline, nil])
        #expect(try await creation.save(event("Café", in: "other")).id == "item-2")
        #expect(Array(server.items.keys) == ["item-2"])
        #expect(keys().count == 3 && Set(keys()).count == 1)
    }

    @Test func whatWasDeletedAndNotCreatedAgainIsSaidAndCreatedByTheNextSave() async throws {
        let (creation, server, keys) = try await elsewhere([offline, offline, offline, nil])
        let error = await #expect(throws: CreateRemoved.self) { try await creation.save(event("Café", in: "other")) }
        #expect(error?.unsure == false && error?.isRefused == false)
        #expect(server.items.isEmpty)
        // Back where it was first: created too, not said to be deleted.
        #expect(try await creation.save(event("Café")).id == "item-2")
        #expect(server.items["item-2"]?["calendarId"] as? String == "work")
        #expect(Set(keys()).count == 1)
        #expect(server.asked.filter { $0 == "calendar_deleteEvent" }.count == 1)
    }

    @Test func aRefusalAfterTheDeleteIsSaidWithIt() async throws {
        let refused = PlimailError.rejected(PlimailError.colorUnavailable, message: nil)
        let (creation, _, keys) = try await elsewhere([refused, nil])
        let error = await #expect(throws: CreateRemoved.self) { try await creation.save(event("Café", in: "other")) }
        #expect(error?.unsure == false && error?.isRefused == true)
        #expect(keys().count == 1)
        #expect(try await creation.save(event("Café", in: "other")).id == "item-2")
    }

    @Test func aCreationWithoutAnAnswerAfterTheDeleteMayBeThere() async throws {
        let (creation, _, _) = try await elsewhere([cut])
        let error = await #expect(throws: CreateRemoved.self) { try await creation.save(event("Café", in: "other")) }
        #expect(error?.unsure == true && creation.mayBeThere)
    }

    @Test func aDeleteWithoutAnAnswerIsNotSaidToBeDone() async throws {
        let (creation, server, _) = try await elsewhere([nil], removals: [cut])
        // The delete arrived: the next try finds nothing, and creates.
        #expect(try await creation.save(event("Café", in: "other")).id == "item-2")
        #expect(server.items.count == 1)

        let real = client(CreatingServer(lose: 3)).eventSteps()
        var steps = real
        steps.remove = { _ in throw URLError(.networkConnectionLost) }
        let never = CreateOnce(steps: steps, pauses: short)
        await #expect(throws: CreateProblem.noAnswer) { try await never.save(event("Café")) }
        await #expect(throws: CreateProblem.noAnswer) { try await never.save(event("Café", in: "other")) }
        #expect(never.mayBeThere)
        #expect(try await never.save(event("Café")).id == "item-1")
    }

    @Test func aDeleteThatWasRefusedIsNotOursWhenSomebodyElseDeletesIt() async throws {
        let server = CreatingServer(lose: 3)
        var steps = client(server).eventSteps()
        steps.remove = { _ in throw PlimailError.rejected("forbidden", message: nil) }
        let creation = CreateOnce(steps: steps, pauses: short)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        await #expect(throws: PlimailError.rejected("forbidden", message: nil)) { try await creation.save(event("Café", in: "other")) }
        server.deleteAll()
        await #expect(throws: CreateProblem.gone) { try await creation.save(event("Café")) }
    }

    @Test func aServerThatTakesNoKeyAnyMoreCannotTell() async throws {
        var takes = true
        let server = CreatingServer(lose: 3)
        var steps = client(server).eventSteps()
        steps.takesKeys = { takes }
        let creation = CreateOnce(steps: steps, pauses: short)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        takes = false
        await #expect(throws: CreateProblem.cannotTell) { try await creation.save(event("Café")) }
        #expect(server.items.count == 1 && creation.mayBeThere)
        // Asked again, the person has decided.
        #expect(try await creation.save(event("Café")).id == "item-2")
    }

    @Test func anUpdateThatFindsNothingOnSuchAServerCannotTell() async throws {
        var takes = true
        let server = CreatingServer(lose: 3, loseUpdates: 3)
        var steps = client(server).eventSteps()
        steps.takesKeys = { takes }
        let creation = CreateOnce(steps: steps, pauses: short)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Thé")) }
        takes = false
        server.renumber()
        await #expect(throws: CreateProblem.cannotTell) { try await creation.save(event("Thé")) }
        #expect(server.items.count == 1 && creation.mayBeThere)
    }

    @Test func aContactOnSuchAServerCannotTellEither() async throws {
        var takes = true
        let server = CreatingServer(lose: 3)
        var steps = client(server).contactSteps()
        steps.takesKeys = { takes }
        let creation = CreateOnce(steps: steps, pauses: short)
        let lea = NewContact(name: "Léa", email: "lea@example.org")
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(lea) }
        takes = false
        await #expect(throws: CreateProblem.cannotTell) { try await creation.save(lea) }
        #expect(server.items.count == 1)
    }

    @Test func anEventDeletedMeanwhileIsSaidThenMadeAnew() async throws {
        let server = CreatingServer(lose: 3)
        let creation = events(server)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        server.deleteAll()
        await #expect(throws: CreateProblem.gone) { try await creation.save(event("Café")) }
        #expect(try await creation.save(event("Café")).id == "item-2")
    }

    @Test func anIdThatChangedIsAskedForAgain() async throws {
        let server = CreatingServer(lose: 3)
        let steps = client(server).eventSteps()
        var moving = steps
        var first = true
        moving.update = { id, wanted, tried in
            if first {
                first = false
                server.renumber()
            }
            return try await steps.update(id, wanted, tried)
        }
        let creation = CreateOnce(steps: moving, pauses: short)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event("Café")) }
        #expect(try await creation.save(event("Thé")).id == "item-1-bis")
        #expect(server.items.count == 1)
    }

    @Test func aFailingServerIsAskedAgainAndARefusalIsNot() async throws {
        for status in [500, 502, 504] {
            let server = CreatingServer(status: status)
            await #expect(throws: CreateProblem.noAnswer) { try await events(server).save(event("Café")) }
            #expect(server.keys.count == 3)
        }
        for status in [400, 403, 409, 429] {
            let server = CreatingServer(status: status)
            await #expect(throws: PlimailError.self) { try await events(server).save(event("Café")) }
            #expect(server.keys.count == 1)
        }
    }

    /// The failures of one creation after the other; the last one from then on.
    private func failing(_ codes: [URLError.Code], keyed: Bool = true) -> (CreateOnce<NewEvent, MadeEvent>, @MainActor () -> Int) {
        var steps = client(CreatingServer()).eventSteps()
        var sent = 0
        steps.takesKeys = { keyed }
        steps.create = { _, _ in
            sent += 1
            throw URLError(codes[min(sent, codes.count) - 1])
        }
        return (CreateOnce(steps: steps, pauses: short), { sent })
    }

    @Test func aTryThatNeverLeftCountsForNothing() async throws {
        let (offline, sent) = failing([.notConnectedToInternet])
        await #expect(throws: URLError.self) { try await offline.save(event("Café")) }
        #expect(sent() == 1)
        #expect(!offline.mayBeThere)

        // After a lost answer the doubt stays, whatever the later tries say.
        let (lost, tries) = failing([.networkConnectionLost, .notConnectedToInternet])
        await #expect(throws: CreateProblem.noAnswer) { try await lost.save(event("Café")) }
        #expect(tries() == 3)
        #expect(lost.mayBeThere)
    }

    @Test func anAnswerLostWithoutAKeyMayBeThere() async throws {
        let (lost, sent) = failing([.networkConnectionLost], keyed: false)
        await #expect(throws: URLError.self) { try await lost.save(event("Café")) }
        #expect(sent() == 1)
        #expect(lost.mayBeThere)
        let (offline, _) = failing([.cannotConnectToHost], keyed: false)
        await #expect(throws: URLError.self) { try await offline.save(event("Café")) }
        #expect(!offline.mayBeThere)
    }

    @Test func whatTheServerSaysOfAKey() {
        #expect(CreateRefusal(code: "busy", id: nil) == .doubt)
        #expect(CreateRefusal(code: "create_changed", id: "e1") == .changed(id: "e1"))
        #expect(CreateRefusal(code: "create_gone", id: nil) == .gone)
        #expect(CreateRefusal(code: "conflict", id: nil) == nil)
        #expect(CreateRefusal(code: nil, id: nil) == nil)
    }

    @Test func anOlderServerGetsNoKeyAndNoSecondTry() async throws {
        let server = CreatingServer(lose: 1, takesKeys: [false])
        let error = await #expect(throws: (any Error).self) { try await events(server).save(event("Café")) }
        #expect(error.flatMap(PlimailClient.networkError)?.code == .networkConnectionLost)
        #expect(server.keys == [nil])
    }

    @Test func aServerReplacedByAnOlderOneIsNotAskedAgain() async throws {
        let server = CreatingServer(lose: 1, takesKeys: [true, false])
        await #expect(throws: (any Error).self) { try await events(server).save(event("Café")) }
        #expect(server.keys.count == 1)
        #expect(server.asked == ["auth_me", "calendar_createEvent", "auth_me"])
    }

    @Test func aClosedFormSendsNothingMore() async throws {
        let server = CreatingServer(lose: 1)
        let opening = OpenForm<NewEvent, MadeEvent>()
        let creation = opening.creation {
            CreateOnce(steps: client(server).eventSteps(), pauses: [.milliseconds(300)])
        }
        #expect(opening.creation { events(server) } === creation, "one for the form, however many times it is saved")
        let saving = Task { try await creation.save(event("Café")) }
        while server.keys.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        opening.isOpen = false
        let error = await #expect(throws: CancellationError.self) { try await saving.value }
        #expect(server.keys.count == 1)
        // One try went without an answer: it may be there.
        #expect(opening.late(try #require(error)) == .unsure)
    }

    @Test func aContactIsMadeOnceAndTakesEveryFieldOfTheForm() async throws {
        let server = CreatingServer(lose: 3)
        let creation = CreateOnce(steps: client(server).contactSteps(), pauses: short)
        let first = NewContact(name: "Léa", email: "lea@example.com", phone: "+41 79 000 00 00", organization: "Exemple")
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(first) }
        let contact = try await creation.save(NewContact(name: "Léa Exemple", email: "lea@example.com"))
        #expect(contact.id == "item-1" && contact.name == "Léa Exemple")
        #expect(server.items.count == 1 && Set(server.keys).count == 1)
        // What was taken out of the form is taken out of the contact.
        #expect((server.items["item-1"]?["phones"] as? [Any])?.isEmpty == true)
        #expect(server.items["item-1"]?["organization"] as? String == "")
    }

    @Test func theWordsSayWhatWasNotMadeTwice() {
        #expect(CreateProblem.noAnswer.words(forContact: false).fr.contains("l'événement ne sera pas créé deux fois"))
        #expect(CreateProblem.noAnswer.words(forContact: true).fr.contains("le contact ne sera pas créé deux fois"))
        #expect(CreateProblem.gone.words(forContact: true) != CreateProblem.gone.words(forContact: false))
    }
}
