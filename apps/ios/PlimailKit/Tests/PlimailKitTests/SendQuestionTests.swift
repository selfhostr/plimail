import Foundation
import Testing

@testable import PlimailKit

/// « Le message précédent est peut-être déjà parti. Envoyer aussi cette version ? » is asked for another message only: each of
/// these was asked about, or would have been, though it is the same one, or though nothing had left.
@Suite struct SendQuestionTests {
    private func message() -> OutgoingMessage {
        var message = OutgoingMessage(
            from: SenderIdentity(accountId: "a", name: "Alex", email: "alex@example.org"),
            to: ["bob@example.org", "lea@example.org"], cc: ["paul@example.org"], subject: "Dîner samedi", body: "Avec plaisir",
            quotedBody: "Le 3 déc. Bob a écrit :\n> Samedi ?", inReplyTo: "<m1@example.org>", references: "<m0@example.org>",
            files: [.init(filename: "plan.pdf", contentType: "application/pdf", data: Data([1, 2, 3]))])
        message.quotedBodyHtml = "<p>Samedi ?<img src=\"cid:a\"></p>"
        message.forwarded = [ForwardedPart(messageId: "m1", part: "2", contentId: "a"), ForwardedPart(messageId: "m1", part: "3", filename: "b.pdf")]
        return message
    }

    /// Lost, then `change`: whether it asks, and whether the key is another one.
    private func asks(_ change: (inout OutgoingMessage) -> Void) -> Bool {
        var key = SendKey()
        let first = key.key(for: message())
        key.failed(SendFailure(code: nil, isCertain: false))
        var next = message()
        change(&next)
        let asked = key.previousMayHaveLeft(before: next)
        #expect((key.key(for: next) != first) == asked, "the key follows the question")
        return asked
    }

    @Test func theOrderTheCaseAndTheNamesOfTheRecipients() {
        #expect(!asks { $0.to = ["lea@example.org", "bob@example.org"] })
        #expect(!asks { $0.to = ["Bob@Example.org", "lea@example.org ", "LEA@example.org"] })
        #expect(!asks { $0.to = ["Bob Martin <bob@example.org>", "lea@example.org"] })
        #expect(asks { $0.to = ["bob@example.org"] })
        #expect(asks { $0.cc = []; $0.to.append("paul@example.org") }, "moved from Cc to À")
    }

    @Test func spacesAndLineEnds() {
        #expect(!asks { $0.body = "Avec  plaisir\n" })
        #expect(!asks { $0.body = "Avec\u{A0}plaisir"; $0.subject = " Dîner samedi " })
        #expect(asks { $0.body = "Avecplaisir" })
        #expect(asks { $0.body = "Avec plaisir !" })
        #expect(asks { $0.subject = "Dîner dimanche" })
    }

    @Test func theSameFileAttachedAgain() {
        #expect(!asks { $0.files = [.init(filename: "plan.pdf", contentType: "application/octet-stream", data: Data([1, 2, 3]))] })
        #expect(asks { $0.files = [.init(filename: "plan.pdf", contentType: "application/pdf", data: Data([1, 2, 4]))] })
        #expect(asks { $0.files = [] })
        #expect(asks { $0.forwarded.removeLast() }, "a file of the original taken off")
    }

    /// The original is read again from the server: its words and its pictures may be written in another way.
    @Test func theQuoteReadAgain() {
        #expect(!asks { $0.quotedBodyHtml = "<p>Samedi ?<img src=\"cid:b\"></p>"; $0.forwarded[0].contentId = "b"; $0.forwarded[0].part = "4" })
        #expect(!asks { $0.quotedBodyHtml = nil; $0.forwarded.removeFirst(); $0.references = nil })
        #expect(asks { $0.quotedBodyHtml = nil; $0.quotedBody = nil })
    }

    /// The accounts are read again while the composer is open: the sender's name is not what the user wrote.
    @Test func theSendersNameReadAgain() {
        #expect(!asks { $0.from.name = "Alex Martin" })
        #expect(asks { $0.from.aliasId = "x" })
        #expect(asks { $0.bodyHasSignature = true }, "the signature taken off")
        #expect(asks { $0.priority = .high })
    }

    @Test func theDraftAndTheTimeOfUndo() {
        #expect(!asks { $0.draft = DraftPointer(uid: 9, folder: "Drafts", accountId: "a"); $0.undoSeconds = 12 })
    }

    @Test func aTimeCountsToTheMinute() {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        var key = SendKey()
        _ = key.key(for: message(), at: date)
        #expect(!key.previousMayHaveLeft(before: message(), at: date + 30))
        #expect(key.previousMayHaveLeft(before: message(), at: date + 60))
    }

    /// « Dans 1 heure » chosen again two minutes later.
    @Test func inOneHourChosenAgainIsTheSameTime() {
        let now = Date(timeIntervalSince1970: 1_800_000_010)
        let first = SendLater.inOneHour(from: now)
        var key = SendKey()
        #expect(key.sameChoice(first, for: message(), now: now) == first)
        let value = key.key(for: message(), at: first)
        key.failed(SendFailure(code: nil, isCertain: false))
        let later = now + 120
        let again = key.sameChoice(SendLater.inOneHour(from: later), for: message(), now: later)
        #expect(again == first && key.question(before: message(), at: again) == nil)
        #expect(key.key(for: message(), at: again) == value)
        // A day chosen by hand, another text, or much later: what the user asked for.
        #expect(key.sameChoice(first + 86_400, for: message(), now: later) == first + 86_400)
        var other = message()
        other.body = "Non"
        #expect(key.sameChoice(SendLater.inOneHour(from: later), for: other, now: later) == SendLater.inOneHour(from: later))
        #expect(key.sameChoice(SendLater.inOneHour(from: now + 3_600), for: message(), now: now + 3_600) == SendLater.inOneHour(from: now + 3_600))
    }

    /// The request never reached the server: nothing can have left.
    @Test func aServerThatWasNeverReached() {
        let failure = { (code: URLError.Code, offline: Bool) in SendFailure(noAnswer: URLError(code), offlineBefore: offline) }
        for never in [failure(.notConnectedToInternet, true), failure(.cannotFindHost, false), failure(.cannotConnectToHost, false)] {
            var key = SendKey()
            _ = key.key(for: message())
            key.failed(never)
            var other = message()
            other.body = "Non"
            #expect(never.isCertain && !key.previousMayHaveLeft(before: other))
        }
        for unknown in [failure(.timedOut, false), failure(.networkConnectionLost, true), failure(.notConnectedToInternet, false)] {
            #expect(!unknown.isCertain)
        }
        #expect(failure(.notConnectedToInternet, true).text.contains(SendFailure.reason(SendFailure.offline)?.text ?? "-"))
    }

    /// A first try, or one more after a definite refusal, never asks.
    @Test func neverForAFirstTryNorAfterARefusal() {
        var key = SendKey()
        #expect(key.question(before: message()) == nil && key.question(before: message(), at: .now) == nil)
        for refusal in [
            SendFailure(status: 400, json: ["error": "to required"]), SendFailure(status: 413, json: ["error": "x", "code": "payload_too_large"]),
            SendFailure(status: 422, json: ["error": "x", "code": "too_much_storage"]), SendFailure(status: 429, json: ["error": "x"]),
            SendFailure(status: 503, json: ["error": "x", "code": "smtp_disabled"]), SendFailure(status: 502, json: ["error": "Could not fetch the message"]),
        ] {
            _ = key.key(for: message(), at: .now)
            key.failed(refusal)
            var other = message()
            other.body = "Non"
            #expect(key.question(before: other, at: .now) == nil && key.question(before: other) == nil, "\(refusal)")
        }
    }
}
