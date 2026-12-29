/// What the server says of the mail that goes with a write of the agenda (`inviteError`, `inviteErrorCode`). The write itself is
/// done: without these words, one whose mail did not leave looks like a success.
public enum EventMail: Sendable, Equatable {
    /// It left, or there was none to send.
    case fine
    /// It did not leave: the guests, or the organizer, do not know.
    case untold
    /// `check_sent`: the server cannot say whether it left.
    case unsure

    init(error: String?, code: String?) {
        if code == "check_sent" {
            self = .unsure
        } else {
            self = error == nil && code == nil ? .fine : .untold
        }
    }

    /// After a creation, a change or a delete of `event`, its title; nil when there is nothing to say.
    public func text(event: String) -> String? { words(event: event)?.text }

    /// After an answer to an invitation: its mail goes to the organizer.
    public var answerText: String? { self == .fine ? nil : Self.answerUntold.text }

    func words(event: String) -> Translated? {
        switch self {
        case .fine: nil
        case .untold:
            Translated(
                fr: "« \(event) » : l'agenda est à jour, mais l'e-mail qui prévient les autres participants n'est pas parti. Prévenez-les vous-même si besoin.",
                en: "“\(event)”: the calendar is up to date, but the email telling the other participants was not sent. Let them know yourself if needed.",
                de: "„\(event)“: Der Kalender ist aktuell, aber die E-Mail an die anderen Teilnehmenden wurde nicht gesendet. Informieren Sie sie bei Bedarf selbst.",
                it: "«\(event)»: il calendario è aggiornato, ma l'e-mail che avvisa gli altri partecipanti non è stata inviata. Se serve, avvisali tu.")
        case .unsure:
            Translated(
                fr: "« \(event) » : l'agenda est à jour, mais l'invitation n'est peut-être pas partie. Vérifiez vos messages envoyés ou demandez aux invités.",
                en: "“\(event)”: the calendar is up to date, but the invitation may not have been sent. Check your sent messages or ask the guests.",
                de: "„\(event)“: Der Kalender ist aktuell, aber die Einladung wurde möglicherweise nicht gesendet. Prüfen Sie Ihre gesendeten Nachrichten oder fragen Sie die Gäste.",
                it: "«\(event)»: il calendario è aggiornato, ma l'invito potrebbe non essere partito. Controlla i messaggi inviati o chiedi agli invitati.")
        }
    }

    static let answerUntold = Translated(
        fr: "Votre réponse est enregistrée, mais l'e-mail à l'organisateur n'est pas parti. Prévenez-le vous-même si besoin.",
        en: "Your reply is saved, but the email to the organizer was not sent. Let them know yourself if needed.",
        de: "Ihre Antwort ist gespeichert, aber die E-Mail an den Organisator wurde nicht gesendet. Informieren Sie ihn bei Bedarf selbst.",
        it: "La risposta è salvata, ma l'e-mail all'organizzatore non è stata inviata. Se serve, avvisalo tu.")
}

extension PlimailError {
    /// What `answer` and `reply` throw when an earlier answer to the same meeting is still being sent (409 `busy`): it may be
    /// written already.
    static let answerBusy = "answerBusy"

    public var isAnswerBusy: Bool {
        if case .rejected(let code, _) = self { return code == Self.answerBusy }
        return false
    }

    public static var answerBusyText: String { answerBusyWords.text }

    static let answerBusyWords = Translated(
        fr: "Votre réponse est déjà en cours d'envoi. Vérifiez dans un instant.",
        en: "Your reply is already being sent. Check again in a moment.",
        de: "Ihre Antwort wird bereits gesendet. Sehen Sie gleich noch einmal nach.",
        it: "La risposta è già in fase di invio. Controlla tra un momento.")

    /// The 409 of an answer.
    static func answerConflict(_ body: Components.Schemas.CodedError?) -> PlimailError {
        .rejected(body?.code == "busy" ? answerBusy : "conflict", message: body?.error)
    }
}
