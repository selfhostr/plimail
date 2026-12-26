public import Foundation

// A send is held by the server for the time of « Annuler », then it leaves: its outcome is asked for (`mailSend.sendStatus`),
// because a refusal that comes after the toast must not go unnoticed. Some mail servers take minutes to accept a message.
// The rule and the words are the web's (apps/web/src/screens/compose/held.ts).

public struct HeldSendStatus: Sendable, Equatable {
    public enum Outcome: Sendable, Equatable {
        case done
        /// It did not leave: the message comes back in the composer. The reason, when it is a known one.
        case failed(Translated?)
        /// Nobody knows: the user looks in the sent mail.
        case unknown
    }

    /// Nil while it is not over.
    public var outcome: Outcome?
    /// The mail server has the whole message and has not answered yet; a server before it never says so.
    public var awaitingServer: Bool
    /// `check_sent`: the server refuses the key of the send from now on. Otherwise the same message under the same key gets the
    /// answer of the first time.
    public var checkSent = false
    /// `.done` because « Annuler » stopped it: nothing left.
    public var isCancelled = false

    public init(outcome: Outcome?, awaitingServer: Bool = false) {
        self.outcome = outcome
        self.awaitingServer = awaitingServer
    }

    init(json: [String: Any]) {
        switch json["status"] as? String {
        case "sent", "cancelled": outcome = .done
        // The mail server took the message and never answered: sent again by mistake, it could arrive twice.
        case "failed" where json["code"] as? String == SendFailure.checkSent: outcome = .unknown
        case "failed", "lost": outcome = .failed(SendFailure.reason(json["code"] as? String))
        case "unknown": outcome = .unknown
        default: outcome = nil
        }
        awaitingServer = json["awaitingServer"] as? Bool == true
        isCancelled = json["status"] as? String == "cancelled"
        checkSent = json["code"] as? String == SendFailure.checkSent
    }
}

public enum HeldSend {
    /// How long the outcome is asked for past the time of « Annuler »: the longest a send can last on the server, and a margin.
    public static let watch: TimeInterval = 30 * 60

    /// Fast while the answer usually comes, then slower.
    public static func pause(after elapsed: TimeInterval) -> TimeInterval { elapsed < 60 ? 2 : elapsed < 300 ? 5 : 15 }

    /// What to say of a send still going on, nil when there is nothing new; `said`: how many were said.
    public static func notice(after elapsed: TimeInterval, said: Int) -> (text: Translated, said: Int)? {
        if elapsed >= 60, said < 2 { return (waitingLong, 2) }
        if elapsed >= 20, said < 1 { return (waiting, 1) }
        return nil
    }

    static let waiting = Translated(
        fr: "Le serveur de mail vérifie le message.", en: "The mail server is checking the message.",
        de: "Der Mailserver prüft die Nachricht.", it: "Il server di posta sta verificando il messaggio.")
    static let waitingLong = Translated(
        fr: "Le serveur de mail vérifie encore le message, cela peut prendre quelques minutes. Vous pouvez continuer, l'envoi se poursuit.",
        en: "The mail server is still checking the message, which can take a few minutes. You can carry on, sending continues.",
        de: "Der Mailserver prüft die Nachricht noch, das kann einige Minuten dauern. Sie können weiterarbeiten, das Senden läuft weiter.",
        it: "Il server di posta sta ancora verificando il messaggio, può richiedere qualche minuto. Puoi continuare, l'invio prosegue.")
    public static let sent = Translated(fr: "Message envoyé", en: "Message sent", de: "Nachricht gesendet", it: "Messaggio inviato")
    public static let failed = Translated(
        fr: "L'envoi a échoué.", en: "Sending failed.", de: "Senden fehlgeschlagen.", it: "Invio non riuscito.")
    public static let unknown = Translated(
        fr: "Le message est peut-être parti : vérifiez Envoyés.", en: "The message may have been sent: check Sent.",
        de: "Die Nachricht wurde möglicherweise gesendet: Ordner Gesendet prüfen.",
        it: "Il messaggio potrebbe essere stato inviato: controlla Posta inviata.")
    /// The same of a message to send later. The app has no screen for them: the web does.
    public static let unknownScheduled = Translated(
        fr: "Le message est peut-être déjà programmé : vérifiez les envois programmés, sur le web.",
        en: "The message may already be scheduled: check the scheduled messages, on the web.",
        de: "Die Nachricht ist möglicherweise schon geplant: Prüfen Sie die geplanten Nachrichten im Web.",
        it: "Il messaggio potrebbe essere già programmato: controlla i messaggi programmati, sul web.")
    /// Opens such a message again.
    public static let reopen = Translated(fr: "Rouvrir", en: "Reopen", de: "Erneut öffnen", it: "Riapri")
}

extension PlimailClient {
    /// Where a held send is.
    public func heldSendStatus(pendingId: String) async throws -> HeldSendStatus {
        let (status, data) = try await rawJSON(.get, "/api/mail/send/\(Self.queryEscape(pendingId))", operation: "mailSend_sendStatus")
        guard status == 200, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw PlimailError.rejected("status\(status)", message: nil)
        }
        return HeldSendStatus(json: json)
    }
}
