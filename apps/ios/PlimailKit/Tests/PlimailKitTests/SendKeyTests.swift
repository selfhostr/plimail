import Foundation
import HTTPTypes
import PlimailKitTesting
import Testing

@testable import PlimailKit

@Suite struct SendKeyTests {
    private func message(_ body: String, draft: Int? = nil) -> OutgoingMessage {
        OutgoingMessage(
            from: SenderIdentity(accountId: "a", name: "Alex", email: "alex@example.org"), to: ["bob@example.org"], subject: "S", body: body,
            draft: draft.map { DraftPointer(uid: $0, folder: "Drafts", accountId: "a") })
    }
    private let refused = SendFailure(status: 500, json: ["error": "x"])
    private let lost = SendFailure(code: nil, isCertain: false)

    @Test func aRetryKeepsTheKey() {
        var key = SendKey()
        let first = key.key(for: message("a", draft: 1))
        key.failed(lost)
        #expect(key.key(for: message("a", draft: 2)) == first, "a draft saved meanwhile is the same message")
        key.failed(refused)
        #expect(key.key(for: message("a")) == first)
    }

    /// The server would answer the known key with « sent » though the first text left, not this one.
    @Test func anotherMessageAfterALostAnswerIsAskedAboutAndTakesANewKey() {
        var key = SendKey()
        #expect(!key.previousMayHaveLeft(before: message("a")), "nothing was sent")
        let first = key.key(for: message("a"))
        // The answer is lost, whether or not the failure was told.
        #expect(key.previousMayHaveLeft(before: message("b")))
        key.failed(lost)
        #expect(key.previousMayHaveLeft(before: message("b")))
        #expect(!key.previousMayHaveLeft(before: message("a", draft: 3)), "the same message: the same key is enough")
        var other = message("a")
        other.to = ["lea@example.org"]
        #expect(key.previousMayHaveLeft(before: other))
        other = message("a")
        other.files = [.init(filename: "a.pdf", contentType: "application/pdf", data: Data([1]))]
        #expect(key.previousMayHaveLeft(before: other))
        #expect(key.key(for: message("b")) != first)
        key.failed(refused)
        #expect(!key.previousMayHaveLeft(before: message("c")), "refused for certain")
    }

    /// The server found that the content is not the one it has under this key.
    @Test func theServerCanSayThatItIsAnotherMessage() {
        var key = SendKey()
        let first = key.key(for: message("a"))
        let changed = SendFailure(status: 409, json: ["error": "x", "code": "send_changed"])
        #expect(changed.isAnotherMessage && !changed.isCertain && !changed.mayHaveLeft)
        key.failed(changed)
        #expect(key.previousMayHaveLeft(before: message("a")), "asked, even with nothing changed since")
        #expect(key.key(for: message("a")) != first)
    }

    @Test func aMessageToSendLaterFollowsTheSameRule() {
        var key = SendKey()
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let first = key.key(for: message("a"), at: date)
        #expect(key.key(for: message("a"), at: date) == first)
        #expect(key.previousMayHaveLeft(before: message("a"), at: date + 60))
        #expect(key.key(for: message("a"), at: date + 60) != first)
    }

    @Test func aNewKeyOnlyForAnotherMessageAfterACertainRefusal() {
        var key = SendKey()
        let first = key.key(for: message("a"))
        key.failed(refused)
        let second = key.key(for: message("b"))
        #expect(second != first)
        // Told to look in the sent mail, the user sends it again.
        key.failed(SendFailure(status: 409, json: ["error": "x", "code": "check_sent"]))
        #expect(key.key(for: message("b")) != second)
    }

    @Test func whatIsCertain() {
        let certain = { (status: Int, json: [String: Any]?) in SendFailure(status: status, json: json).isCertain }
        #expect(certain(400, ["error": "x"]) && certain(500, ["error": "x"]) && certain(503, ["error": "x", "code": "smtp_disabled"]))
        #expect(!certain(500, ["error": "x", "code": "check_sent"]) && !certain(409, ["error": "already being sent"]))
        #expect(!certain(502, nil) && !certain(504, nil) && !certain(502, ["error": "Bad gateway"]), "a gateway does not know")
        #expect(!certain(500, ["error": "Internal server error"]) && !certain(408, ["error": "x"]))
        #expect(certain(502, ["error": "Sign in again", "code": "oauth_reauth"]))
        #expect(SendFailure(status: 500, json: ["error": "Message was rejected"]).text == HeldSend.failed.text)
    }

    /// A 4xx, a rate limit or a file the server could not read says nothing of the earlier try whose answer was lost.
    @Test func onlyNotSentClearsTheDoubt() {
        for other in [
            SendFailure(status: 429, json: ["error": "Too many", "code": "rate_limited"]),
            SendFailure(status: 503, json: ["error": "busy", "code": "server_busy"]),
            SendFailure(status: 500, json: ["error": "Message was rejected by the mail server."]),
            SendFailure(status: 502, json: ["error": "Could not fetch attachment: a.pdf"]),
        ] {
            #expect(other.isCertain)
            var key = SendKey()
            let first = key.key(for: message("a"))
            key.failed(lost)
            #expect(key.key(for: message("a")) == first)
            key.failed(other)
            #expect(key.previousMayHaveLeft(before: message("b")), "\(other)")
            #expect(key.key(for: message("a")) == first, "the same message keeps its key")
            key.failed(SendFailure(status: 500, json: ["error": "Failed to send message. Please try again.", "code": "not_sent"]))
            #expect(!key.previousMayHaveLeft(before: message("b")))
        }
    }

    @Test func notSentIsAFailureInPlainWords() {
        let failure = SendFailure(status: 500, json: ["error": "Failed to send message. Please try again.", "code": "not_sent"])
        #expect(failure.isCertain && failure.isNotSent && !failure.mayHaveLeft && !failure.isAnotherMessage)
        #expect(failure.text == HeldSend.failed.text)
    }

    /// « Envoyer », no answer, then « Envoyer plus tard »: the first may have left, and the other way round.
    @Test func sendingLaterWhatMayHaveLeftIsAskedAbout() {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        var key = SendKey()
        let first = key.key(for: message("a"))
        key.failed(lost)
        #expect(key.question(before: message("a"), at: date) == .scheduleToo(wasLater: false))
        #expect(key.key(for: message("a"), at: date) != first)
        key.failed(lost)
        #expect(key.question(before: message("a")) == .sendToo(wasLater: true))
    }

    /// The server has an earlier version under this key: the way to the scheduled mails, not a failure to try again.
    @Test func anEarlierVersionAlreadyScheduledShowsTheWayThere() throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        var key = SendKey()
        let first = key.key(for: message("a"), at: date)
        key.failed(SendFailure(status: 409, json: ["error": "x", "code": "send_changed"]))
        let question = try #require(key.question(before: message("a"), at: date))
        #expect(question == .alreadyScheduled && question.showsScheduled && question.detail != nil)
        #expect(key.key(for: message("a"), at: date) != first)
        #expect(SendQuestion.scheduledMails(of: URL(string: "https://mail.example.org")!).absoluteString == "https://mail.example.org/mail/scheduled")
    }

    /// Told that it may have left, the same message goes again only once that was read.
    @Test func whatMayHaveLeftIsAskedAboutBeforeItGoesAgain() {
        var key = SendKey()
        let first = key.key(for: message("a"))
        key.failed(SendFailure(status: 500, json: ["error": "x", "code": "check_sent"]))
        #expect(key.question(before: message("a")) == .sendAgain)
        #expect(key.question(before: message("b")) == .sendToo(wasLater: false))
        #expect(key.key(for: message("a")) != first)
    }

    /// Opened again after a send nobody knows the end of: the server settles the same message by its key; after `check_sent` it
    /// refuses that key, so it asks.
    @Test func aMessageOpenedAgainInDoubtDoesNotGoTwiceInSilence() {
        var key = SendKey()
        let first = key.key(for: message("a"))
        var reopened = key
        #expect(reopened.question(before: message("a")) == nil)
        #expect(reopened.key(for: message("a")) == first, "the server gives the first answer again")
        #expect(key.question(before: message("b")) == .sendToo(wasLater: false))
        key.failed(.doubt)
        #expect(key.question(before: message("a")) == .sendAgain)
    }

    /// The composer was closed before the answer: opened again after a refusal, the message says why and goes under its key,
    /// without a question; the doubt of a try before it stays.
    @Test func aRefusalAfterTheComposerWasClosed() {
        let refusal = SendFailure(status: 503, json: ["error": "x", "code": "smtp_disabled"])
        #expect(refusal.textAfterClosing(later: false) == refusal.text && refusal.textAfterClosing(later: true) == refusal.scheduleText)
        #expect(refusal.text != refusal.scheduleText)
        #expect(lost.textAfterClosing(later: false) == HeldSend.unknown.text)
        #expect(lost.textAfterClosing(later: true) == HeldSend.unknownScheduled.text, "in the scheduled mails, not in Envoyés")
        var key = SendKey()
        let first = key.key(for: message("a"))
        key.failed(refusal)
        #expect(key.question(before: message("b")) == nil && key.key(for: message("a")) == first)
        key.failed(lost)
        _ = key.key(for: message("a"))
        key.failed(refusal)
        #expect(key.question(before: message("b")) == .sendToo(wasLater: false))
    }

    @Test func theKeyGoesWithTheSend() async throws {
        let transport = FixtureTransport()
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        #expect(try await client.send(message("a"), key: "k-1") == .sent(rejected: []))
        #expect(transport.requests.last?.headerFields[HTTPField.Name("X-Idempotency-Key")!] == "k-1")
    }
}
