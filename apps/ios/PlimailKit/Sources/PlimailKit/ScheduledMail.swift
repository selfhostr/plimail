public import Foundation
import HTTPTypes

// The scheduled mails (`mailSend.listScheduled`): what will leave, when, and what went wrong. The rules and the words are the
// web's (apps/web/src/screens/mail/ScheduledScreen.tsx); « Remettre en brouillon » is the phone's.

public struct ScheduledMail: Sendable, Equatable, Identifiable {
    public enum Status: String, Sendable {
        case scheduled, editing, sending, paused, failed, uncertain, cancelled, sent
        /// One this version of the app does not know: shown, with nothing to do.
        case other
    }

    public enum Action: String, Sendable, CaseIterable {
        case keepDate, changeDate, sendNow, backToDraft, cancel, restore
    }

    public var id: String
    public var accountId: String
    public var status: Status
    public var sendAt: Date
    /// « Envoyer maintenant » in its time of « Annuler ».
    public var isSendingNow = false
    public var sentAt: Date?
    public var restoreUntil: Date?
    public var pauseReason: String?
    public var failureDetail: String?
    /// Nil once sent: its content is erased.
    public var summary: Summary?

    public struct Summary: Sendable, Equatable {
        public var subject: String
        public var to: [String]
    }

    init?(json: [String: Any]) {
        guard let id = json["id"] as? String, let accountId = json["accountId"] as? String,
            let sendAt = (json["sendAt"] as? String).flatMap(PlimailClient.instant)
        else { return nil }
        self.id = id
        self.accountId = accountId
        self.sendAt = sendAt
        status = (json["status"] as? String).flatMap(Status.init) ?? .other
        isSendingNow = json["sendingNow"] as? Bool == true
        sentAt = (json["sentAt"] as? String).flatMap(PlimailClient.instant)
        restoreUntil = (json["restoreUntil"] as? String).flatMap(PlimailClient.instant)
        pauseReason = json["pauseReason"] as? String
        failureDetail = (json["failureDetail"] as? String)?.nilIfEmpty
        summary = (json["summary"] as? [String: Any]).map {
            Summary(subject: $0["subject"] as? String ?? "", to: $0["to"] as? [String] ?? [])
        }
    }

    /// The account is to be repaired first.
    private var waitsForAccount: Bool { status == .paused && ["needs_reauth", "account_disabled"].contains(pauseReason) }

    /// The server refuses a date closer than a minute.
    public static func isAhead(_ date: Date, now: Date = .now) -> Bool { date.timeIntervalSince(now) > 60 }

    /// What can be done with it, in the order of the menu. `isTakenBack`: it is a draft on this phone now; restored, both versions
    /// could leave.
    public func actions(isTakenBack: Bool = false, now: Date = .now) -> [Action] {
        switch status {
        case .sending, .sent, .other: return []
        case .cancelled where isTakenBack: return []
        case .cancelled: return restoreUntil.map { $0 > now } == true ? [.restore] : []
        case .editing: return [.sendNow, .cancel]
        case .scheduled where isSendingNow: return [.cancel]
        case .scheduled, .paused, .failed, .uncertain:
            var actions: [Action] = [.sendNow, .backToDraft, .cancel]
            if !waitsForAccount { actions.insert(.changeDate, at: 0) }
            if status == .paused, !waitsForAccount, Self.isAhead(sendAt, now: now) { actions.insert(.keepDate, at: 0) }
            return actions
        }
    }

    /// It may have left already: taken back, it is asked about before it goes again.
    public var mayHaveLeft: Bool { status == .uncertain || pauseReason == "restored" }

    /// Something is about to change on the server: the list is read again soon.
    public func isMoving(now: Date = .now) -> Bool {
        status == .sending || (status == .scheduled && sendAt.timeIntervalSince(now) < 60)
    }

    public var isWarning: Bool { status == .failed || status == .uncertain }

    /// Its state in words, nil when it only waits for its date. `when`: a date as the app writes it.
    public func statusText(isTakenBack: Bool = false, when: (Date) -> String) -> String? {
        typealias Words = ScheduledText
        switch status {
        case .scheduled: return isSendingNow ? Words.sendingNow.text : nil
        case .cancelled: return isTakenBack ? Words.takenBack.text : Words.cancelled.text
        case .sent: return sentAt.map { Words.sent(when($0)).text } ?? HeldSend.sent.text
        case .paused:
            if pauseReason == "restored" { return Words.restored.text }
            return pauseReason == "needs_reauth" ? Words.reauth.text : Words.paused.text
        case .failed: return [Words.failed.text, failureDetail].compactMap { $0 }.joined(separator: " ")
        case .uncertain: return Words.uncertain.text
        case .sending: return Words.sending.text
        case .editing: return Words.editing.text
        case .other: return nil
        }
    }
}

/// What the server said instead of doing it.
public enum ScheduledFailure: Error, Sendable, Equatable {
    /// It may have left already: asked, then done with `confirmed`.
    case mustConfirm
    /// It changed meanwhile.
    case changed
    case date
    case switchedOff
    case gone
    case tooMany
    case other

    init(status: Int, code: String?) {
        switch (status, code) {
        case (409, let code?) where code.hasPrefix("confirm_"): self = .mustConfirm
        case (_, "smtp_disabled"): self = .switchedOff
        case (_, "too_many"): self = .tooMany
        case (400, _): self = .date
        case (404, _): self = .gone
        case (409, _): self = .changed
        default: self = .other
        }
    }

    public var text: String {
        switch self {
        case .mustConfirm: ScheduledText.confirmBody.text
        case .changed:
            Translated(
                fr: "Ce mail a changé d'état entre-temps. La liste a été rechargée.",
                en: "This message changed state in the meantime. The list was reloaded.",
                de: "Der Status dieser Nachricht hat sich inzwischen geändert. Die Liste wurde neu geladen.",
                it: "Lo stato di questo messaggio è cambiato nel frattempo. L'elenco è stato ricaricato.").text
        case .date:
            Translated(
                fr: "Cette date est passée ou trop lointaine. Choisissez-en une autre.", en: "This date is past or too far away. Pick another one.",
                de: "Dieses Datum ist vorbei oder liegt zu weit in der Zukunft. Bitte ein anderes wählen.",
                it: "Questa data è passata o troppo lontana. Scegline un'altra.").text
        case .switchedOff: SendFailure.reason("smtp_disabled")?.text ?? ""
        case .gone:
            Translated(
                fr: "Cet envoi n'existe plus.", en: "This send no longer exists.", de: "Diese Sendung existiert nicht mehr.",
                it: "Questo invio non esiste più.").text
        case .tooMany:
            Translated(
                fr: "Vous avez déjà 100 envois programmés.", en: "You already have 100 scheduled messages.",
                de: "Sie haben bereits 100 geplante Nachrichten.", it: "Hai già 100 messaggi programmati.").text
        case .other:
            Translated(
                fr: "L'action n'a pas pu aboutir.", en: "The action could not be completed.",
                de: "Die Aktion konnte nicht abgeschlossen werden.", it: "Impossibile completare l'azione.").text
        }
    }
}

/// The words of the screen.
public enum ScheduledText {
    public static let title = Translated(fr: "Programmés", en: "Scheduled", de: "Geplant", it: "Programmati")
    public static let empty = Translated(
        fr: "Aucun envoi programmé. Un mail programmé depuis « Envoyer plus tard » apparaît ici.",
        en: "No scheduled sends. A message scheduled from “Send later” shows up here.",
        de: "Keine geplanten Sendungen. Eine über „Später senden“ geplante Nachricht erscheint hier.",
        it: "Nessun invio programmato. Un messaggio programmato da “Invia più tardi” compare qui.")
    public static let loadError = Translated(
        fr: "Impossible de charger les envois programmés.", en: "Could not load scheduled sends.",
        de: "Geplante Sendungen konnten nicht geladen werden.", it: "Impossibile caricare gli invii programmati.")
    /// Over a list read before the network went.
    public static let stale = Translated(
        fr: "Hors ligne : cette liste n'est peut-être plus à jour.", en: "Offline: this list may be out of date.",
        de: "Offline: Diese Liste ist möglicherweise nicht mehr aktuell.", it: "Offline: questo elenco potrebbe non essere aggiornato.")
    public static let noRecipient = Translated(fr: "(sans destinataire)", en: "(no recipient)", de: "(kein Empfänger)", it: "(nessun destinatario)")
    public static let noSubject = Translated(fr: "(sans objet)", en: "(no subject)", de: "(kein Betreff)", it: "(nessun oggetto)")
    public static let contentGone = Translated(
        fr: "Envoyé : son contenu a été effacé du serveur.", en: "Sent: its content was erased from the server.",
        de: "Gesendet: Der Inhalt wurde vom Server gelöscht.", it: "Inviato: il contenuto è stato cancellato dal server.")

    public static func name(_ action: ScheduledMail.Action) -> Translated {
        switch action {
        case .keepDate: Translated(fr: "Garder cette date", en: "Keep this date", de: "Datum beibehalten", it: "Mantieni questa data")
        case .changeDate: Translated(fr: "Changer la date", en: "Change the date", de: "Datum ändern", it: "Cambia la data")
        case .sendNow: Translated(fr: "Envoyer maintenant", en: "Send now", de: "Jetzt senden", it: "Invia ora")
        case .backToDraft:
            Translated(fr: "Remettre en brouillon", en: "Turn back into a draft", de: "Wieder zum Entwurf machen", it: "Riporta in bozza")
        case .cancel: Translated(fr: "Annuler l'envoi", en: "Cancel send", de: "Senden abbrechen", it: "Annulla invio")
        case .restore: Translated(fr: "Rétablir", en: "Restore", de: "Wiederherstellen", it: "Ripristina")
        }
    }

    public static let confirmTitle = Translated(fr: "Envoyer quand même ?", en: "Send anyway?", de: "Trotzdem senden?", it: "Inviare comunque?")
    public static let confirmBody = Translated(
        fr: "Ce mail a peut-être déjà été envoyé lors d'une tentative précédente. L'envoyer maintenant peut faire un doublon.",
        en: "This message may already have been sent during an earlier attempt. Sending it now could create a duplicate.",
        de: "Diese Nachricht wurde möglicherweise bereits bei einem früheren Versuch gesendet. Wenn Sie sie jetzt senden, kann ein Duplikat entstehen.",
        it: "Questo messaggio potrebbe essere già stato inviato durante un tentativo precedente. Inviarlo ora potrebbe creare un duplicato.")
    public static let confirmDateTitle = Translated(
        fr: "Programmer quand même ?", en: "Schedule it anyway?", de: "Trotzdem planen?", it: "Programmare comunque?")
    public static let confirmDateBody = Translated(
        fr: "Ce mail est peut-être déjà parti. Il partira encore une fois à la date choisie.",
        en: "This mail may already have gone out. It will leave once more at the chosen date.",
        de: "Diese E-Mail wurde vielleicht schon gesendet. Sie geht zum gewählten Zeitpunkt noch einmal hinaus.",
        it: "Questa email potrebbe essere già partita. Partirà ancora una volta alla data scelta.")
    public static let schedule = Translated(fr: "Programmer", en: "Schedule", de: "Planen", it: "Programma")
    public static let plainTitle = Translated(
        fr: "Remettre en brouillon sans la mise en forme ?", en: "Turn back into a draft without the formatting?",
        de: "Ohne Formatierung wieder zum Entwurf machen?", it: "Riportare in bozza senza la formattazione?")
    public static let plainBody = Translated(
        fr: "L'iPhone reprend le texte seul : la mise en forme et les images dans le texte seront perdues.",
        en: "The iPhone takes back the text alone: the formatting and the pictures in the text will be lost.",
        de: "Das iPhone übernimmt nur den Text: Die Formatierung und die Bilder im Text gehen verloren.",
        it: "L'iPhone riprende solo il testo: la formattazione e le immagini nel testo andranno perse.")

    public static let scheduled = Translated(fr: "Envoi programmé.", en: "Send scheduled.", de: "Versand geplant.", it: "Invio programmato.")
    public static let sendingSoon = Translated(
        fr: "Envoi dans 10 secondes.", en: "Sending in 10 seconds.", de: "Wird in 10 Sekunden gesendet.", it: "Invio tra 10 secondi.")
    public static let sendCancelled = Translated(fr: "Envoi annulé.", en: "Send cancelled.", de: "Senden abgebrochen.", it: "Invio annullato.")

    static let sendingNow = Translated(fr: "Envoi imminent", en: "About to send", de: "Wird gleich gesendet", it: "Invio imminente")
    static let sending = Translated(fr: "En cours d'envoi", en: "Sending", de: "Wird gesendet", it: "Invio in corso")
    static let editing = Translated(fr: "En cours de modification", en: "Being edited", de: "In Bearbeitung", it: "In modifica")
    static let cancelled = Translated(fr: "Annulé", en: "Cancelled", de: "Abgebrochen", it: "Annullato")
    static let takenBack = Translated(
        fr: "Remis en brouillon", en: "Turned back into a draft", de: "Wieder zum Entwurf gemacht", it: "Riportato in bozza")
    static func sent(_ when: String) -> Translated {
        Translated(fr: "Envoyé \(when)", en: "Sent \(when)", de: "Gesendet \(when)", it: "Inviato \(when)")
    }
    static let paused = Translated(fr: "En pause", en: "Paused", de: "Pausiert", it: "In pausa")
    static let reauth = Translated(
        fr: "En pause : le compte doit être reconnecté.", en: "Paused: the account needs to be reconnected.",
        de: "Pausiert: Das Konto muss neu verbunden werden.", it: "In pausa: l'account deve essere riconnesso.")
    static let restored = Translated(
        fr: "En pause : le serveur a été restauré, ce mail est peut-être déjà parti.",
        en: "Paused: the server was restored, this email may already have been sent.",
        de: "Pausiert: Der Server wurde wiederhergestellt, diese E-Mail wurde vielleicht schon gesendet.",
        it: "In pausa: il server è stato ripristinato, questa email potrebbe essere già partita.")
    static let failed = Translated(fr: "Échec.", en: "Failed.", de: "Fehlgeschlagen.", it: "Non riuscito.")
    static let uncertain = Translated(
        fr: "Envoi incertain : le serveur n'a pas confirmé.", en: "Send uncertain: the server did not confirm.",
        de: "Senden ungewiss: Der Server hat nicht bestätigt.", it: "Invio incerto: il server non ha confermato.")
}

/// A scheduled mail as the composer takes it back.
public struct ScheduledContent: Sendable {
    public var draft: Draft
    public var files: [OutgoingMessage.File]
    /// It was written with formatting: this app writes plain text.
    public var losesFormatting: Bool
    /// What the server says now, not when the list was read: an attempt may have been made since.
    public var mayHaveLeft = false

    /// The key it is sent under next: with the doubt when an earlier version may have left, or may still leave at its date.
    public func sendKey(mayHaveLeft: Bool, stillScheduled date: Date? = nil) -> SendKey {
        var key = SendKey()
        guard mayHaveLeft || date != nil else { return key }
        var message = OutgoingMessage(
            from: SenderIdentity(accountId: draft.accountId ?? "", aliasId: draft.aliasId, name: "", email: ""), to: draft.to, cc: draft.cc,
            bcc: draft.bcc, subject: draft.subject, body: draft.body, quotedBody: draft.quotedBody, inReplyTo: draft.inReplyTo,
            references: draft.references, priority: draft.priority, readReceipt: draft.readReceipt, files: files)
        message.quotedBodyHtml = draft.quotedBodyHtml
        _ = key.key(for: message, at: mayHaveLeft ? nil : date)
        key.failed(.doubt)
        return key
    }
}

extension PlimailClient {
    private static let scheduledPath = "/api/mail/scheduled"

    /// The mails not sent, by date, then the last ones sent.
    public func scheduledMails() async throws -> [ScheduledMail] {
        let json = try await scheduled(.get, "", operation: "mailSend_listScheduled")
        return (json["messages"] as? [[String: Any]] ?? []).compactMap(ScheduledMail.init(json:))
    }

    /// Leaves in 10 seconds; the result undoes it until then.
    public func sendScheduledNow(id: String, confirmed: Bool = false) async throws -> String? {
        try await scheduled(
            .post, "/\(Self.queryEscape(id))/send-now", confirmed ? ["confirm": true] : [:], operation: "mailSend_sendScheduledNow")["undoToken"]
            as? String
    }

    public func undoScheduledSendNow(id: String, token: String) async throws {
        _ = try await scheduled(
            .post, "/\(Self.queryEscape(id))/send-now/undo", ["undoToken": token], operation: "mailSend_undoScheduledSendNow")
    }

    public func reschedule(id: String, at date: Date, timeZone: String, confirmed: Bool = false) async throws {
        var body: [String: Any] = ["sendAt": date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)), "timeZone": timeZone]
        if confirmed { body["confirm"] = true }
        _ = try await scheduled(.patch, "/\(Self.queryEscape(id))", body, operation: "mailSend_rescheduleScheduled")
    }

    /// It can be restored for ten minutes.
    public func cancelScheduled(id: String) async throws {
        _ = try await scheduled(.post, "/\(Self.queryEscape(id))/cancel", [:], operation: "mailSend_cancelScheduled")
    }

    public func restoreScheduled(id: String) async throws {
        _ = try await scheduled(.post, "/\(Self.queryEscape(id))/restore", [:], operation: "mailSend_restoreScheduled")
    }

    /// The whole of it, with its files, to open it in the composer.
    public func scheduledContent(_ mail: ScheduledMail) async throws -> ScheduledContent {
        let path = "\(Self.scheduledPath)/\(Self.queryEscape(mail.id))"
        let data = try await rawGet(path, operation: "mailSend_getScheduled", maxBytes: 24 << 20)
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let spec = json["spec"] as? [String: Any]
        else { throw ScheduledFailure.gone }
        let text = { (key: String) in (spec[key] as? String)?.nilIfEmpty }
        let addresses = { (key: String) in spec[key] as? [String] ?? [] }
        let body = text("body") ?? ""
        let isHtml = spec["bodyIsHtml"] as? Bool == true
        var draft = Draft(
            to: addresses("to"), cc: addresses("cc"), bcc: addresses("bcc"), subject: text("subject") ?? "",
            body: isHtml ? MessageBody(html: body, text: nil).plainText ?? "" : body, quotedBody: text("quotedBody"), inReplyTo: text("inReplyTo"),
            references: text("references"), accountId: mail.accountId, aliasId: text("aliasId"))
        // The pictures of the quote are among the files, and no longer say where they stood: the quote goes as text then.
        if let html = text("quotedBodyHtml") {
            if html.range(of: "cid:", options: .caseInsensitive) == nil {
                draft.quotedBodyHtml = html
            } else if draft.quotedBody == nil {
                draft.quotedBody = MessageBody(html: html, text: nil).plainText
            }
        }
        draft.quoteResolved = true
        draft.signatureOff = text("signature") == nil
        draft.priority = text("priority").flatMap(OutgoingMessage.Priority.init) ?? .normal
        draft.readReceipt = spec["readReceipt"] as? Bool == true
        var files: [OutgoingMessage.File] = []
        for row in json["attachments"] as? [[String: Any]] ?? [] {
            guard let index = row["index"] as? Int else { continue }
            let bytes = try await rawGet("\(path)/attachments/\(index)", operation: "mailSend_getScheduledAttachment", maxBytes: 32 << 20)
            files.append(
                OutgoingMessage.File(
                    filename: row["filename"] as? String ?? "file", contentType: row["contentType"] as? String ?? "application/octet-stream",
                    data: bytes))
        }
        return ScheduledContent(
            draft: draft, files: files, losesFormatting: isHtml && MessageBody.hasFormatting(body),
            mayHaveLeft: ScheduledMail(json: json)?.mayHaveLeft ?? false)
    }

    private func scheduled(
        _ method: HTTPRequest.Method, _ path: String, _ body: [String: Any]? = nil, operation: String
    ) async throws -> [String: Any] {
        let (status, data) = try await rawJSON(
            method, Self.scheduledPath + path, body: body.map { try JSONSerialization.data(withJSONObject: $0) }, operation: operation)
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard status == 200 else { throw ScheduledFailure(status: status, code: json?["code"] as? String) }
        return json ?? [:]
    }
}

extension MessageBody {
    /// More than lines of text: what a plain text loses.
    static func hasFormatting(_ html: String) -> Bool {
        html.range(
            of: "<(b|strong|i|em|u|s|strike|del|a|img|ul|ol|li|h[1-6]|table|font|blockquote|pre|code)\\b|\\bstyle\\s*=",
            options: [.regularExpression, .caseInsensitive]) != nil
    }
}
