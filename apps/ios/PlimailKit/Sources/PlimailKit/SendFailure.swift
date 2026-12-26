import Foundation

/// A send the server refused, or whose answer never came.
public struct SendFailure: Error, Sendable, Equatable {
    static let checkSent = "check_sent"
    static let sendChanged = "send_changed"
    static let notSent = "not_sent"
    /// The phone's own.
    static let offline = "offline"
    static let unreachable = "unreachable"

    public var code: String?
    /// This request sent nothing, for sure: the server said why. Without it (a lost answer, a gateway) it may have. It says
    /// nothing of an earlier try whose answer was lost: only `not_sent` does.
    public var isCertain: Bool

    public init(code: String?, isCertain: Bool) {
        self.code = code
        self.isCertain = isCertain
    }

    /// From an answer that is not a success. A `409` is a send still under way, or one that may have left (`check_sent`).
    init(status: Int, json: [String: Any]?) {
        code = json?["code"] as? String
        let said = (json?["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        isCertain = Self.saysNothingLeft(status: status, code: code, said: said)
    }

    /// No answer. The server was never reached when its name or its door was not found. « Offline » says so only of a phone that
    /// was offline before it tried (`offlineBefore`): a network lost on the way says the same.
    public init(noAnswer error: any Error, offlineBefore: Bool) {
        let network = PlimailClient.networkError(error)?.code
        switch network {
        case .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost:
            self.init(code: Self.unreachable, isCertain: true)
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff:
            self.init(code: offlineBefore ? Self.offline : nil, isCertain: offlineBefore)
        default:
            self.init(code: nil, isCertain: false)
        }
    }

    private static func saysNothingLeft(status: Int, code: String?, said: String) -> Bool {
        if code == checkSent || code == sendChanged { return false }
        if code == notSent { return true }
        // Not the words of our server, or those of an error it did not foresee (apps/api/src/middleware.ts).
        if said.isEmpty || said == "Internal server error" { return false }
        switch status {
        // Too slow to come in whole, or being delivered at this moment.
        case 408, 409, 504: return false
        // Ours comes before the delivery (a file not fetched, an account to sign in again); a gateway's says nothing.
        case 502: return code != nil || said.hasPrefix("Could not ") || said.hasPrefix("OAuth access token")
        default: return true
        }
    }

    /// Nothing went under this key, whatever an earlier try did (specs/api/mail-send.md, « What a failure says »).
    public var isNotSent: Bool { code == Self.notSent }

    /// What a held send ended in when nobody knows whether it left, and its key is spent.
    public static let doubt = SendFailure(code: checkSent, isCertain: false)

    public var mayHaveLeft: Bool { code == Self.checkSent }

    /// The server knows the key with another content: the first message may have left, this one did not. Asked about, not a failure.
    public var isAnotherMessage: Bool { code == Self.sendChanged }

    /// What the composer says.
    public var text: String {
        if mayHaveLeft { return HeldSend.unknown.text }
        guard isCertain else { return Self.noAnswer.text }
        return [HeldSend.failed.text, Self.reason(code)?.text].compactMap { $0 }.joined(separator: " ")
    }

    /// The same of « Envoyer plus tard ».
    public var scheduleText: String {
        guard isCertain else { return Self.noAnswer.text }
        return [Self.notScheduled.text, Self.reason(code)?.text].compactMap { $0 }.joined(separator: " ")
    }

    /// What is said of a message whose composer was closed before the answer, and that can be opened again.
    public func textAfterClosing(later: Bool) -> String {
        if isCertain { return later ? scheduleText : text }
        return later ? HeldSend.unknownScheduled.text : HeldSend.unknown.text
    }

    private static let notScheduled = Translated(
        fr: "L'envoi n'a pas pu être programmé.", en: "The message could not be scheduled.",
        de: "Das Senden konnte nicht geplant werden.", it: "Non è stato possibile programmare l'invio.")

    private static let noAnswer = Translated(
        fr: "Le serveur n'a pas confirmé l'envoi. Réessayez : le message ne partira pas deux fois.",
        en: "The server did not confirm the sending. Try again: the message will not leave twice.",
        de: "Der Server hat das Senden nicht bestätigt. Versuchen Sie es erneut: Die Nachricht geht nicht zweimal hinaus.",
        it: "Il server non ha confermato l'invio. Riprova: il messaggio non partirà due volte.")

    /// The known reasons in words; the server's own sentence is English and is never shown.
    static func reason(_ code: String?) -> Translated? {
        switch code {
        case offline:
            Translated(
                fr: "Vous êtes hors ligne. Réessayez une fois connecté.", en: "You are offline. Try again once connected.",
                de: "Sie sind offline. Versuchen Sie es mit Verbindung erneut.", it: "Sei offline. Riprova una volta connesso.")
        case unreachable:
            Translated(
                fr: "Le serveur ne répond pas. Vérifiez la connexion.", en: "The server does not answer. Check the connection.",
                de: "Der Server antwortet nicht. Prüfen Sie die Verbindung.", it: "Il server non risponde. Controlla la connessione.")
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
/// holds now: another content takes another key, and so does a message sent later that was first sent now. The same rules as
/// Android's (`SendAttempt.kt`).
///
/// Codable: kept with the message (`LocalDraft`), so that an app killed after a send still knows what may have left. The files
/// count by their hash there, never by their bytes.
public struct SendKey: Sendable, Codable {
    public private(set) var value = UUID().uuidString

    /// What the user can change of what the reader receives, as the server compares it (packages/smtp/src/content.ts): a retry
    /// of the same message never reads as another one. Left out: the order, the letter case and the names of the addresses,
    /// spaces and line ends, the sender's name, the words and the pictures of the quote, `references`, the type of a file and
    /// what it was attached as, the saved draft, the time of « Annuler ». A date counts to the minute.
    private struct Content: Sendable, Equatable, Codable {
        private struct File: Sendable, Hashable, Codable {
            var name: String
            /// The SHA-256 of its bytes.
            var print: String
        }

        private var from: [String?]
        private var addresses: [[String]]
        private var subject: String
        private var text: String
        private var isQuoting: Bool
        private var inReplyTo: String?
        private var bodyHasSignature: Bool
        private var priority: OutgoingMessage.Priority
        private var readReceipt: Bool
        private var files: Set<File>
        private var forwarded: Set<String>
        private var minute: Int?
        var isLater: Bool { minute != nil }

        init(_ message: OutgoingMessage, _ date: Date?) {
            from = [message.from.accountId, message.from.aliasId]
            addresses = [message.to, message.cc, message.bcc].map(Self.even(addresses:))
            subject = Self.even(message.subject)
            text = Self.even(message.body)
            isQuoting = [message.quotedBody, message.quotedBodyHtml].contains { !Self.even($0 ?? "").isEmpty }
            inReplyTo = message.inReplyTo
            bodyHasSignature = message.bodyHasSignature
            priority = message.priority
            readReceipt = message.readReceipt
            files = Set(message.files.map { File(name: Self.even($0.filename), print: Fingerprint.of($0.data)) })
            forwarded = Set(message.forwarded.filter { $0.contentId == nil }.map { $0.id.lowercased() })
            minute = date.map { Int(($0.timeIntervalSince1970 / 60).rounded(.down)) }
        }

        /// Runs of spaces and line ends as one space.
        private static func even(_ text: String) -> String {
            String(text.unicodeScalars.filter { !["\u{AD}", "\u{200B}", "\u{FEFF}"].contains($0) })
                .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        }

        /// `Name <a@b>` or `a@b`: the address alone.
        private static func even(addresses: [String]) -> [String] {
            Set(addresses.map { entry in
                var address = entry[...]
                if entry.last == ">", let open = entry.lastIndex(of: "<") { address = entry[entry.index(after: open)...].dropLast() }
                return address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            }).sorted()
        }
    }

    /// The last message handed to the server under the key, and what is known of it.
    private struct Attempt: Sendable, Codable {
        enum Known: String, Sendable, Codable { case nothingLeft, unsure, checkSent, changed }

        var content: Content
        /// Until an answer comes, it may have left.
        var known = Known.unsure
        /// The server refuses its key for good.
        var isSpent: Bool { known == .checkSent || known == .changed }
    }
    private var attempt: Attempt?
    private var attemptDate: Date?
    /// What was known of the same message before the request on its way.
    private var before: Attempt.Known?

    public init() {}

    /// A message handed to the server under this key, or under one before it, may have left.
    public var mayHaveLeft: Bool { attempt.map { $0.known != .nothingLeft } ?? false }
    /// The last one was to leave later.
    public var isForLater: Bool { attempt?.content.isLater ?? false }

    /// What to ask before `message` goes, `date` for « Envoyer plus tard »: nil when nothing else can have left, or when it is
    /// the same message once more, that its key keeps from leaving twice.
    public func question(before message: OutgoingMessage, at date: Date? = nil) -> SendQuestion? {
        guard let attempt, attempt.known != .nothingLeft else { return nil }
        let same = attempt.content == Content(message, date)
        if same, !attempt.isSpent { return nil }
        let wasLater = attempt.content.isLater
        if date != nil { return wasLater && attempt.known == .changed ? .alreadyScheduled : .scheduleToo(wasLater: wasLater) }
        return same && attempt.known == .checkSent ? .sendAgain : .sendToo(wasLater: wasLater)
    }

    public func previousMayHaveLeft(before message: OutgoingMessage, at date: Date? = nil) -> Bool {
        question(before: message, at: date) != nil
    }

    /// The key to send `message` with, `date` for « Envoyer plus tard ». After `check_sent` or `send_changed` the server refuses the old key for good.
    public mutating func key(for message: OutgoingMessage, at date: Date? = nil) -> String {
        let content = Content(message, date)
        before = nil
        if let attempt {
            if attempt.content == content, !attempt.isSpent { before = attempt.known } else { value = UUID().uuidString }
        }
        attempt = Attempt(content: content)
        attemptDate = date
        return value
    }

    /// « Dans 1 heure » chosen again after a lost answer is a minute later: the same choice for the same message keeps the time
    /// of the first, so that it is a retry and not another message. Any other date is the user's.
    public func sameChoice(_ date: Date, for message: OutgoingMessage, now: Date = .now) -> Date {
        guard let attempt, attempt.known == .unsure, let first = attemptDate, date != first,
            abs(date.timeIntervalSince(SendLater.inOneHour(from: now))) <= 60, (0...Self.sameChoiceFor).contains(date.timeIntervalSince(first)),
            attempt.content == Content(message, first)
        else { return date }
        return first
    }

    private static let sameChoiceFor: TimeInterval = 15 * 60

    public mutating func failed(_ failure: SendFailure) {
        if failure.isAnotherMessage {
            attempt?.known = .changed
        } else if failure.mayHaveLeft {
            attempt?.known = .checkSent
        } else if failure.isNotSent {
            attempt?.known = .nothingLeft
        } else if failure.isCertain {
            // Turned away, or refused while it was prepared: an earlier try may have left still.
            attempt?.known = before ?? .nothingLeft
        }
    }
}

/// Asked before a message goes when another may have left already.
public struct SendQuestion: Sendable, Equatable {
    public let title: Translated
    public var detail: Translated?
    /// The button that sends it all the same.
    public let action: Translated
    /// An earlier version is in the scheduled mails: the way there is offered first.
    public var showsScheduled = false

    /// Where the scheduled mails are, on the web: the app has no screen for them.
    public static func scheduledMails(of server: URL) -> URL { server.appending(path: "mail/scheduled") }

    public static let seeScheduled = Translated(
        fr: "Voir les envois programmés", en: "See scheduled messages", de: "Geplante Nachrichten ansehen", it: "Vedi i messaggi programmati")

    private static let send = Translated(fr: "Envoyer aussi", en: "Send this one too", de: "Diese auch senden", it: "Invia anche questa")
    private static let schedule = Translated(
        fr: "Programmer aussi celle-ci", en: "Schedule this one too", de: "Diese auch planen", it: "Programma anche questa")

    static func sendToo(wasLater: Bool) -> SendQuestion {
        SendQuestion(
            title: wasLater
                ? Translated(
                    fr: "Le message précédent est peut-être déjà programmé. Envoyer aussi cette version ?",
                    en: "The previous message may already be scheduled. Send this version too?",
                    de: "Die vorherige Nachricht ist möglicherweise bereits geplant. Diese Version auch senden?",
                    it: "Il messaggio precedente potrebbe essere già programmato. Inviare anche questa versione?")
                : Translated(
                    fr: "Le message précédent est peut-être déjà parti. Envoyer aussi cette version ?",
                    en: "The previous message may already have been sent. Send this version too?",
                    de: "Die vorherige Nachricht wurde möglicherweise bereits gesendet. Diese Version auch senden?",
                    it: "Il messaggio precedente potrebbe essere già partito. Inviare anche questa versione?"),
            action: send)
    }

    static func scheduleToo(wasLater: Bool) -> SendQuestion {
        SendQuestion(
            title: wasLater
                ? Translated(
                    fr: "Le message précédent est peut-être déjà programmé. Programmer aussi cette version ?",
                    en: "The previous message may already be scheduled. Schedule this version too?",
                    de: "Die vorherige Nachricht ist möglicherweise bereits geplant. Diese Version auch planen?",
                    it: "Il messaggio precedente potrebbe essere già programmato. Programmare anche questa versione?")
                : Translated(
                    fr: "Le message précédent est peut-être déjà parti. Programmer aussi cette version ?",
                    en: "The previous message may already have been sent. Schedule this version too?",
                    de: "Die vorherige Nachricht wurde möglicherweise bereits gesendet. Diese Version auch planen?",
                    it: "Il messaggio precedente potrebbe essere già partito. Programmare anche questa versione?"),
            action: schedule)
    }

    /// The same message, that the server says may have left.
    static let sendAgain = SendQuestion(
        title: Translated(
            fr: "Ce message est peut-être déjà parti : vérifiez Envoyés. L'envoyer encore une fois ?",
            en: "This message may already have been sent: check Sent. Send it once more?",
            de: "Diese Nachricht wurde möglicherweise bereits gesendet: Ordner Gesendet prüfen. Noch einmal senden?",
            it: "Questo messaggio potrebbe essere già partito: controlla Posta inviata. Inviarlo ancora una volta?"),
        action: Translated(fr: "Envoyer encore", en: "Send again", de: "Erneut senden", it: "Invia ancora"))

    static let alreadyScheduled = SendQuestion(
        title: Translated(
            fr: "Une version précédente est déjà programmée ou partie", en: "An earlier version is already scheduled or sent",
            de: "Eine frühere Version ist bereits geplant oder gesendet", it: "Una versione precedente è già programmata o inviata"),
        detail: Translated(
            fr: "Elle n'a pas vos derniers changements. Si elle est encore programmée, vous pouvez la modifier, la déplacer ou la supprimer dans les envois programmés, sur le web.",
            en: "It does not have your latest changes. If it is still scheduled, you can change, move or delete it in the scheduled messages, on the web.",
            de: "Ihre letzten Änderungen fehlen darin. Ist sie noch geplant, können Sie sie im Web unter den geplanten Nachrichten ändern, verschieben oder löschen.",
            it: "Non contiene le ultime modifiche. Se è ancora programmata, puoi modificarla, spostarla o eliminarla nei messaggi programmati, sul web."),
        action: schedule, showsScheduled: true)
}
