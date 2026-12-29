import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing

@testable import PlimailKit

/// Takes keys, and gives one answer to everything else; nil: `lost`. `lostMe`: how the question about the keys fails.
private struct OneAnswer: ClientTransport {
    let status: Int?
    var body = #"{"error":"x"}"#
    var lost: URLError.Code = .timedOut
    var lostMe: URLError.Code?

    func send(_ request: HTTPRequest, body _: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        let isMe = operationID == "auth_me"
        if isMe, let lostMe { throw URLError(lostMe) }
        guard let code = isMe ? 200 : status else { throw URLError(lost) }
        let me = #"{"user":{"id":"u1","username":"alex","displayName":"Alex","avatar":null,"avatarColor":0,"isAdmin":false,"totpEnabled":false,"hasPassword":true,"hasLockPin":false,"lockPinLength":null,"locked":false,"createKeys":true}}"#
        let response = HTTPResponse(status: .init(code: code), headerFields: [.contentType: "application/json"])
        return (response, HTTPBody(isMe ? me : body))
    }
}

@MainActor
@Suite struct LateFailureTests {
    private let event = NewEvent(
        calendarId: "c", summary: "Café", allDay: false, start: Date(timeIntervalSince1970: 0), end: Date(timeIntervalSince1970: 3600))
    private let off = #"{"error":"x","code":"caldav_read_only"}"#

    private func client(_ status: Int?, _ body: String = #"{"error":"x"}"#) -> PlimailClient {
        client(OneAnswer(status: status, body: body))
    }

    private func client(_ answer: OneAnswer) -> PlimailClient {
        PlimailClient(
            serverURL: URL(string: "https://mail.example.com")!, store: InMemoryCredentialStore(), transport: answer)
    }

    /// What is said of a creation asked once, its form then closed.
    private func lateCreation(_ answer: OneAnswer) async throws -> LateFailure? {
        let opening = OpenForm<NewEvent, MadeEvent>()
        let steps = client(answer).eventSteps()
        let creation = opening.creation { CreateOnce(steps: steps, pauses: []) }
        let error = await #expect(throws: (any Error).self) { try await creation.save(event) }
        opening.isOpen = false
        return opening.late(try #require(error))
    }

    /// What is said of a call that fails.
    private func late(_ call: () async throws -> Void) async -> LateFailure? {
        do {
            try await call()
            return nil
        } catch {
            return LateFailure(error)
        }
    }

    @Test func anEditOrADeleteRefusedChangedNothing() async throws {
        for (status, body) in [(400, #"{"error":"x"}"#), (403, #"{"error":"x"}"#), (409, #"{"error":"x"}"#), (503, off)] {
            let client = client(status, body)
            #expect(await late { _ = try await client.update(eventId: "e1", event) } == .failed)
            #expect(await late { _ = try await client.deleteEvent(eventId: "e1") } == .failed)
        }
    }

    @Test func anEditOrADeleteWithoutAnAnswerMayBeDone() async throws {
        let busy = #"{"error":"x","code":"server_busy"}"#
        for (status, body) in [(nil, ""), (500, #"{"error":"x"}"#), (502, #"{"error":"x"}"#), (503, busy)] as [(Int?, String)] {
            let client = client(status, body)
            let known = Contact(id: "c1", name: "Léa", email: "lea@example.com")
            #expect(await late { _ = try await client.update(eventId: "e1", event) } == .unsure)
            #expect(await late { _ = try await client.deleteEvent(eventId: "e1") } == .unsure)
            #expect(await late { _ = try await client.update(known, to: NewContact(name: "Léa B", email: "lea@example.com")) } == .unsure)
            #expect(await late { try await client.deleteContact(id: "c1") } == .unsure)
        }
    }

    @Test func withoutAConnectionNothingWasChanged() async throws {
        for code in [URLError.Code.notConnectedToInternet, .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost] {
            let offline = OneAnswer(status: nil, lost: code)
            #expect(await late { _ = try await client(offline).update(eventId: "e1", event) } == .failed)
            #expect(await late { try await client(offline).deleteContact(id: "c1") } == .failed)
            #expect(try await lateCreation(offline) == .failed)
        }
        #expect(try await lateCreation(OneAnswer(status: nil, lost: .networkConnectionLost)) == .unsure)
        #expect(try await lateCreation(OneAnswer(status: nil, lost: .cancelled)) == .unsure)
    }

    @Test func aQuestionThatFailsBeforeTheFirstTryChangedNothing() async throws {
        for code in [URLError.Code.timedOut, .networkConnectionLost, .notConnectedToInternet] {
            #expect(try await lateCreation(OneAnswer(status: 200, lostMe: code)) == .failed)
        }
    }

    @Test func whileTheFormIsOpenItSaysItItself() async throws {
        let opening = OpenForm<NewContact, Contact>()
        #expect(opening.late(CreateProblem.noAnswer) == nil)
        opening.isOpen = false
        #expect(opening.late(CreateProblem.noAnswer) == .unsure)
        // Made by an earlier try, then deleted by somebody: something did change.
        #expect(opening.late(CreateProblem.gone) == .unsure)
        // Closed before anything was sent.
        #expect(opening.late(CancellationError()) == .failed)
    }

    @Test func aRefusalAfterATryWithoutAnAnswerStaysUnsure() async throws {
        let opening = OpenForm<NewEvent, MadeEvent>()
        let lost = client(nil)
        let creation = opening.creation { CreateOnce(steps: lost.eventSteps(), pauses: []) }
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(event) }
        opening.isOpen = false
        #expect(opening.late(PlimailError.rejected("forbidden", message: nil)) == .unsure)

        let refused = OpenForm<NewEvent, MadeEvent>()
        let no = client(403)
        let first = refused.creation { CreateOnce(steps: no.eventSteps(), pauses: []) }
        let error = await #expect(throws: PlimailError.self) { try await first.save(event) }
        refused.isOpen = false
        #expect(refused.late(try #require(error)) == .failed)
    }

    @Test func whatWasDeletedAndNotCreatedAgainIsSaidSo() {
        let opening = OpenForm<NewEvent, MadeEvent>()
        opening.isOpen = false
        let refused = PlimailError.rejected("badRequest", message: nil)
        #expect(opening.late(CreateRemoved(unsure: false, cause: refused)) == .removed)
        #expect(opening.late(CreateRemoved(unsure: true, cause: CreateProblem.noAnswer)) == .removedUnsure)
        #expect(
            LateFailure.removed.saveWords("Café", in: .agenda).fr
                == "L'événement « Café » a été retiré de son premier agenda et n'est pas encore dans l'agenda choisi. Créez-le de nouveau.")
        #expect(
            LateFailure.removedUnsure.saveWords("Léa", in: .contacts).fr
                == "Le contact « Léa » a été retiré de son premier carnet, et le serveur n'a pas confirmé son ajout au carnet choisi. Vérifiez ce carnet avant de le créer de nouveau.")
        #expect(
            CreateRemoved(unsure: false, cause: refused).words(forContact: false).fr
                == "L'événement a été retiré de son premier agenda et n'est pas encore dans l'agenda choisi. Enregistrez-le de nouveau.")
    }

    @Test func theWordsNameWhatItWas() {
        #expect(
            LateFailure.failed.saveWords("Café", in: .agenda).fr
                == "L'enregistrement de « Café » a échoué après la fermeture du formulaire. Rien n'a été modifié dans l'agenda.")
        #expect(
            LateFailure.unsure.saveWords("Léa", in: .contacts).fr
                == "L'enregistrement de « Léa » n'a pas abouti après la fermeture du formulaire. Il a peut-être été fait, en tout ou en partie : vérifiez dans vos contacts avant de recommencer.")
        #expect(
            LateFailure.failed.deleteWords("Léa", in: .contacts).fr
                == "La suppression de « Léa » a échoué. Rien n'a été modifié dans vos contacts.")
        #expect(LateFailure.unsure.deleteWords("Café", in: .agenda).fr.hasSuffix("vérifiez dans l'agenda avant de recommencer."))
    }
}
