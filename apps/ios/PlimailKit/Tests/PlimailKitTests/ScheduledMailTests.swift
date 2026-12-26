import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing

@testable import PlimailKit

@Suite struct ScheduledMailTests {
    /// What was asked, and the answers by operation.
    private final class Server: ClientTransport, @unchecked Sendable {
        var answers: [String: (Int, Any)] = [:]
        var asked: [(method: String, path: String, body: [String: Any])] = []

        func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
            var json: [String: Any] = [:]
            if let body { json = try JSONSerialization.jsonObject(with: await Data(collecting: body, upTo: 1 << 20)) as? [String: Any] ?? [:] }
            asked.append((request.method.rawValue, request.path ?? "", json))
            let (status, answer) = answers[operationID] ?? (404, ["error": "x"])
            var fields = HTTPFields()
            if let bytes = answer as? Data {
                fields[.contentType] = "application/octet-stream"
                fields[.contentDisposition] = "attachment; filename=\"a\""
                return (HTTPResponse(status: .init(code: status), headerFields: fields), HTTPBody(bytes))
            }
            fields[.contentType] = "application/json"
            return (HTTPResponse(status: .init(code: status), headerFields: fields), HTTPBody(try JSONSerialization.data(withJSONObject: answer)))
        }
    }

    private let server = Server()
    private var client: PlimailClient {
        PlimailClient(serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: server)
    }
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func mail(_ status: String, in seconds: TimeInterval = 86_400, _ more: [String: Any] = [:]) -> ScheduledMail {
        let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let row: [String: Any] = [
            "id": "s1", "accountId": "a", "status": status, "sendAt": now.addingTimeInterval(seconds).formatted(iso),
            "summary": ["subject": "S", "to": ["bob@example.org"]],
        ]
        return ScheduledMail(json: row.merging(more) { $1 })!
    }

    @Test func whatCanBeDoneWithEach() {
        #expect(mail("scheduled").actions(now: now) == [.changeDate, .sendNow, .backToDraft, .cancel])
        #expect(mail("scheduled", ["sendingNow": true]).actions(now: now) == [.cancel])
        #expect(mail("uncertain").actions(now: now) == [.changeDate, .sendNow, .backToDraft, .cancel])
        #expect(mail("paused", ["pauseReason": "user"]).actions(now: now).first == .keepDate)
        #expect(mail("paused", in: 30, ["pauseReason": "user"]).actions(now: now).first == .changeDate, "its date is past")
        #expect(mail("paused", ["pauseReason": "needs_reauth"]).actions(now: now) == [.sendNow, .backToDraft, .cancel])
        #expect(mail("sending").actions(now: now).isEmpty && mail("sent").actions(now: now).isEmpty && mail("later-version").actions(now: now).isEmpty)
        let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        #expect(mail("cancelled", ["restoreUntil": now.addingTimeInterval(60).formatted(iso)]).actions(now: now) == [.restore])
        #expect(mail("cancelled", ["restoreUntil": now.addingTimeInterval(-1).formatted(iso)]).actions(now: now).isEmpty)
    }

    /// Its text is a draft on the phone: restored, both versions could leave.
    @Test func aMailTakenBackIsNotRestored() {
        let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let taken = mail("cancelled", ["restoreUntil": now.addingTimeInterval(60).formatted(iso)])
        #expect(taken.actions(isTakenBack: true, now: now).isEmpty && taken.actions(now: now) == [.restore])
        #expect(taken.statusText(isTakenBack: true) { _ in "" } == ScheduledText.takenBack.text)
        #expect(mail("scheduled").actions(isTakenBack: true, now: now).contains(.cancel), "restored on the web")
    }

    @Test func itsStateIsSaid() {
        let said = { (mail: ScheduledMail) in mail.statusText { _ in "demain" } }
        #expect(said(mail("scheduled")) == nil && said(mail("sending")) == ScheduledText.sending.text)
        #expect(said(mail("failed", ["failureDetail": "550 No such user"])) == ScheduledText.failed.text + " 550 No such user")
        #expect(said(mail("uncertain")) == ScheduledText.uncertain.text)
        #expect(said(mail("sent", ["sentAt": "2026-12-26T08:00:00.000Z", "summary": NSNull()])) == ScheduledText.sent("demain").text)
        #expect(mail("sending").isMoving(now: now) && mail("scheduled", in: 10).isMoving(now: now) && !mail("scheduled").isMoving(now: now))
        #expect(mail("uncertain").mayHaveLeft && mail("paused", ["pauseReason": "restored"]).mayHaveLeft && !mail("failed").mayHaveLeft)
    }

    @Test func theListAndTheActions() async throws {
        server.answers["mailSend_listScheduled"] = (200, [
            "messages": [["id": "s1", "accountId": "a", "status": "scheduled", "sendAt": "2027-01-16T08:00:00.000Z", "summary": NSNull()], ["id": "broken"]],
            "moreSent": false,
        ])
        #expect(try await client.scheduledMails().map(\.id) == ["s1"])
        server.answers["mailSend_sendScheduledNow"] = (200, ["undoToken": "t"])
        #expect(try await client.sendScheduledNow(id: "s1", confirmed: true) == "t")
        #expect(server.asked.last?.path == "/api/mail/scheduled/s1/send-now" && server.asked.last?.body["confirm"] as? Bool == true)
        server.answers["mailSend_undoScheduledSendNow"] = (200, [:])
        try await client.undoScheduledSendNow(id: "s1", token: "t")
        #expect(server.asked.last?.body["undoToken"] as? String == "t")
        server.answers["mailSend_rescheduleScheduled"] = (200, [:])
        try await client.reschedule(id: "s1", at: now, timeZone: "Europe/Zurich")
        #expect(server.asked.last?.method == "PATCH" && server.asked.last?.body["sendAt"] as? String == "2027-01-15T08:00:00.000Z")
        #expect(server.asked.last?.body["confirm"] == nil)
    }

    @Test func aRefusalSaysWhich() async throws {
        let refusals: [(Int, String?, ScheduledFailure)] = [
            (409, "confirm_uncertain", .mustConfirm), (409, "sending_now", .changed), (409, nil, .changed), (404, nil, .gone),
            (400, "too_soon", .date), (503, "smtp_disabled", .switchedOff), (422, "too_many", .tooMany), (500, nil, .other),
        ]
        for (status, code, expected) in refusals {
            var json: [String: Any] = ["error": "x"]
            json["code"] = code
            server.answers["mailSend_cancelScheduled"] = (status, json)
            await #expect(throws: expected) { try await client.cancelScheduled(id: "s1") }
            #expect(!expected.text.isEmpty)
        }
    }

    private func answer(_ spec: [String: Any]) {
        let blank: [String: Any] = ["to": ["bob@example.org"], "cc": [], "bcc": [], "subject": "S", "body": "Bonjour", "bodyIsHtml": false, "priority": "high"]
        server.answers["mailSend_getScheduled"] = (200, [
            "id": "s1", "spec": blank.merging(spec) { $1 }, "attachments": [["index": 0, "filename": "a.txt", "contentType": "text/plain", "size": 2]],
        ])
        server.answers["mailSend_getScheduledAttachment"] = (200, Data([1, 2]))
    }

    @Test func aMailIsTakenBackWhole() async throws {
        answer(["quotedBody": "> Salut", "quotedBodyHtml": "<p>Salut</p>", "inReplyTo": "<m@example.org>", "aliasId": "al", "readReceipt": true])
        let content = try await client.scheduledContent(mail("scheduled"))
        #expect(content.draft.to == ["bob@example.org"] && content.draft.body == "Bonjour" && content.draft.priority == .high && content.draft.readReceipt)
        #expect(content.draft.accountId == "a" && content.draft.aliasId == "al" && content.draft.inReplyTo == "<m@example.org>")
        #expect(content.draft.quotedBodyHtml == "<p>Salut</p>" && content.draft.quoteResolved && content.draft.signatureOff)
        #expect(content.files.map(\.filename) == ["a.txt"] && content.files.first?.data == Data([1, 2]) && !content.losesFormatting)
        #expect(server.asked.last?.path == "/api/mail/scheduled/s1/attachments/0")
        #expect(!content.sendKey(mayHaveLeft: false).mayHaveLeft)
    }

    /// Written on the web: said before the formatting goes. The pictures of a quote have lost their place.
    @Test func whatThePhoneCannotKeep() async throws {
        answer(["body": "<div>Un</div><div>deux</div>", "bodyIsHtml": true, "signature": "<p>Alex</p>"])
        var content = try await client.scheduledContent(mail("scheduled"))
        #expect(content.draft.body == "Un\ndeux" && !content.losesFormatting && !content.draft.signatureOff)
        answer(["body": "<p>Un <b>deux</b></p>", "bodyIsHtml": true, "quotedBodyHtml": "<p>Salut<img src=\"cid:x\"></p>"])
        content = try await client.scheduledContent(mail("scheduled"))
        #expect(content.losesFormatting && content.draft.quotedBodyHtml == nil && content.draft.quotedBody == "Salut")
    }

    /// The list was read before the attempt: the doubt is the server's of now.
    @Test func anAttemptSinceTheListIsKnown() async throws {
        server.answers["mailSend_getScheduled"] = (200, [
            "id": "s1", "accountId": "a", "status": "uncertain", "sendAt": "2027-01-16T08:00:00.000Z",
            "spec": ["to": ["bob@example.org"], "subject": "S", "body": "Bonjour", "bodyIsHtml": false], "attachments": [],
        ])
        #expect(try await client.scheduledContent(mail("scheduled")).mayHaveLeft)
        answer([:])
        #expect(try await !client.scheduledContent(mail("scheduled")).mayHaveLeft)
    }

    /// Taken back in doubt: the same message asks before it goes.
    @Test func theDoubtComesWithIt() async throws {
        answer([:])
        let content = try await client.scheduledContent(mail("uncertain"))
        var message = OutgoingMessage(
            from: SenderIdentity(accountId: "a", name: "Alex", email: "a@example.org"), to: ["bob@example.org"], subject: "S", body: "Bonjour",
            priority: .high, files: content.files)
        #expect(content.sendKey(mayHaveLeft: true).question(before: message) == .sendAgain)
        let still = content.sendKey(mayHaveLeft: false, stillScheduled: now)
        #expect(still.isForLater && still.question(before: message) == .sendToo(wasLater: true))
        message.body = "Autre"
        #expect(content.sendKey(mayHaveLeft: true).question(before: message) == .sendToo(wasLater: false))
    }
}
