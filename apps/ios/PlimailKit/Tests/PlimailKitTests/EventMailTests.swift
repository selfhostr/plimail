import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing

@testable import PlimailKit

/// Gives one answer to every request.
private struct OneAnswer: ClientTransport {
    let status: Int
    let body: String

    func send(_ request: HTTPRequest, body _: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        (HTTPResponse(status: .init(code: status), headerFields: [.contentType: "application/json"]), HTTPBody(body))
    }
}

@Suite struct EventMailTests {
    private let event = NewEvent(
        calendarId: "c", summary: "Café", allDay: false, start: Date(timeIntervalSince1970: 0), end: Date(timeIntervalSince1970: 3600))
    private let invitation = PendingInvitation(key: "k", uid: "u", summary: "Café", start: .now, end: .now)

    private func client(_ status: Int, _ body: String) -> PlimailClient {
        PlimailClient(
            serverURL: URL(string: "https://mail.example.com")!, store: InMemoryCredentialStore(),
            transport: OneAnswer(status: status, body: body))
    }

    /// Every write of the agenda that may send a mail.
    private func outcomes(_ client: PlimailClient) async throws -> [EventMail] {
        let made = try await client.create(event)
        let updated = try await client.update(eventId: "e1", event)
        let deleted = try await client.deleteEvent(eventId: "e1")
        let answered = try await client.answer(eventId: "e1", .accepted)
        let replied = try await client.reply(to: invitation, .declined)
        return [made.mail, updated, deleted, answered, replied]
    }

    @Test func aMailThatDidNotLeaveIsNotASuccess() async throws {
        let untold = client(200, #"{"ok":true,"eventId":"e1","inviteError":"SMTP down"}"#)
        #expect(try await outcomes(untold) == Array(repeating: .untold, count: 5))
        let unsure = client(200, #"{"ok":true,"eventId":"e1","inviteError":"x","inviteErrorCode":"check_sent"}"#)
        #expect(try await outcomes(unsure) == Array(repeating: .unsure, count: 5))
        let fine = client(200, #"{"ok":true,"eventId":"e1","invitesSent":1}"#)
        #expect(try await outcomes(fine) == Array(repeating: .fine, count: 5))
    }

    @Test func theWordsNameTheEvent() {
        #expect(EventMail.fine.words(event: "Café") == nil && EventMail.fine.answerText == nil)
        #expect(EventMail.untold.words(event: "Café")?.fr.hasPrefix("« Café » : l'agenda est à jour, mais l'e-mail") == true)
        #expect(EventMail.unsure.words(event: "Café")?.fr.contains("n'est peut-être pas partie") == true)
        #expect(EventMail.untold.answerText != nil)
    }

    @Test func anAnswerStillBeingSentIsNotAConflict() async throws {
        let busy = client(409, #"{"error":"x","code":"busy"}"#)
        let first = await #expect(throws: PlimailError.self) { try await busy.answer(eventId: "e1", .accepted) }
        #expect(first?.isAnswerBusy == true)
        let second = await #expect(throws: PlimailError.self) { try await busy.reply(to: invitation, .accepted) }
        #expect(second?.isAnswerBusy == true)
        let changed = client(409, #"{"error":"x","code":"conflict"}"#)
        let third = await #expect(throws: PlimailError.self) { try await changed.answer(eventId: "e1", .accepted) }
        #expect(third?.isAnswerBusy == false)
        #expect(PlimailError.answerBusyWords.fr == "Votre réponse est déjà en cours d'envoi. Vérifiez dans un instant.")
    }
}
