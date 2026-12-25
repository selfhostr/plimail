import Foundation

/// A send the server refused, or whose answer never came.
public struct SendFailure: Error, Sendable, Equatable {
    static let checkSent = "check_sent"
    static let sendChanged = "send_changed"

    public var code: String?
    /// The message did not leave, for sure: the server said why. Without it (a lost answer, a gateway) it may have.
    public var isCertain: Bool

    public init(code: String?, isCertain: Bool) {
        self.code = code
        self.isCertain = isCertain
    }

    /// From an answer that is not a success. A `409` is a send still under way, or one that may have left (`check_sent`).
    init(status: Int, json: [String: Any]?) {
        code = json?["code"] as? String
        let ours = json?["error"] is String
        isCertain = ours && status != 409 && status != 504 && code != Self.checkSent
    }

    public var mayHaveLeft: Bool { code == Self.checkSent }

    /// The server knows the key with another content: the first message may have left, this one did not. Asked about, not a failure.
    public var isAnotherMessage: Bool { code == Self.sendChanged }

    /// What the composer says.
    public var text: String {
        if mayHaveLeft { return HeldSend.unknown.text }
        guard isCertain else { return Self.noAnswer.text }
        return [HeldSend.failed.text, Self.reason(code)?.text].compactMap { $0 }.joined(separator: " ")
    }

    private static let noAnswer = Translated(
        fr: "Le serveur n'a pas confirmé l'envoi. Réessayez : le message ne partira pas deux fois.",
        en: "The server did not confirm the sending. Try again: the message will not leave twice.",
        de: "Der Server hat das Senden nicht bestätigt. Versuchen Sie es erneut: Die Nachricht geht nicht zweimal hinaus.",
        it: "Il server non ha confermato l'invio. Riprova: il messaggio non partirà due volte.")

    /// The known reasons in words; the server's own sentence is English and is never shown.
    static func reason(_ code: String?) -> Translated? {
        switch code {
        case "smtp_disabled":
            Translated(
                fr: "L'envoi est désactivé sur ce serveur.", en: "Sending is turned off on this server.",
                de: "Das Senden ist auf diesem Server deaktiviert.", it: "L'invio è disattivato su questo server.")
        case "smtp_auth_disabled":
            Translated(
                fr: "Microsoft bloque l'envoi depuis les apps pour ce compte : votre administrateur peut le rétablir.",
                en: "Microsoft blocks sending from apps for this account: your administrator can turn it back on.",
                de: "Microsoft blockiert das Senden aus Apps für dieses Konto: Ihre Administration kann es wieder einschalten.",
                it: "Microsoft blocca l'invio dalle app per questo account: il tuo amministratore può riattivarlo.")
        case "oauth_reauth":
            Translated(
                fr: "Reconnectez ce compte dans les réglages.", en: "Sign in to this account again in the settings.",
                de: "Melden Sie dieses Konto in den Einstellungen erneut an.", it: "Accedi di nuovo a questo account nelle impostazioni.")
        case "oauth_app_config":
            Translated(
                fr: "La connexion à ce fournisseur est mal réglée : prévenez votre administrateur.",
                en: "The sign-in with this provider is not set up correctly: tell your administrator.",
                de: "Die Anmeldung bei diesem Anbieter ist falsch eingerichtet: Informieren Sie Ihre Administration.",
                it: "L'accesso a questo fornitore non è configurato bene: avvisa il tuo amministratore.")
        case "rate_limited":
            Translated(
                fr: "Trop de messages en peu de temps : réessayez dans une minute.", en: "Too many messages in a short time: try again in a minute.",
                de: "Zu viele Nachrichten in kurzer Zeit: Versuchen Sie es in einer Minute erneut.",
                it: "Troppi messaggi in poco tempo: riprova tra un minuto.")
        default: nil
        }
    }
}

/// The key of a send (`X-Idempotency-Key`), or of a message to send later: the same on every retry of the same message, so that a
/// lost answer never sends it twice. The server answers a key it knows with what it did the first time, whatever the message
/// holds now: another content takes another key.
public struct SendKey: Sendable {
    public private(set) var value = UUID().uuidString
    private struct Content: Sendable, Equatable {
        var message: OutgoingMessage
        var date: Date?

        init(_ message: OutgoingMessage, _ date: Date?) {
            self.message = message
            self.message.draft = nil
            self.message.undoSeconds = nil
            self.date = date
        }
    }
    private var sent: Content?
    private var last: SendFailure?

    public init() {}

    /// `message` is not the one sent before, whose answer never came: that one may have left too, so the user is asked first.
    /// (Told to look in the sent mail, `check_sent`, they have been.)
    public func previousMayHaveLeft(before message: OutgoingMessage, at date: Date? = nil) -> Bool {
        if last?.isAnotherMessage == true { return true }
        guard let sent, sent != Content(message, date) else { return false }
        return !(last?.isCertain ?? false) && !(last?.mayHaveLeft ?? false)
    }

    /// The key to send `message` with, `date` for « Envoyer plus tard ». After `check_sent` or `send_changed` the server refuses the old key for good.
    public mutating func key(for message: OutgoingMessage, at date: Date? = nil) -> String {
        let content = Content(message, date)
        if let sent, sent != content || last?.mayHaveLeft == true || last?.isAnotherMessage == true { value = UUID().uuidString }
        last = nil
        sent = content
        return value
    }

    public mutating func failed(_ failure: SendFailure) { last = failure }
}
