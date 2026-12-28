public import Foundation
import HTTPTypes
internal import OpenAPIRuntime

// The recovery address (Réglages › Sécurité): where the reset links, the sign-in codes and the security notices go. A new one
// is only active once the link mailed to it was opened. The rules, the words and the errors are the web's
// (apps/web/src/settings/security: RecoveryGroup.tsx, recoveryErrors.ts, strings.ts).

/// The active address, and the one waiting for its link (nil too from a server that does not say).
public struct RecoveryEmail: Sendable, Equatable {
    public var active: String?
    public var pending: String?

    public init(active: String? = nil, pending: String? = nil) {
        self.active = active
        self.pending = pending
    }
}

/// Why the server refused a change.
public enum RecoveryEmailError: Error, Sendable, Equatable, CaseIterable {
    case wrongPassword, passwordNeeded, noPassword, tooManyTries, tooManyLinks, invalid, taken, cannotSend, notSent, other

    /// From the server's answer. The password's own budget has a code; the budget of links (5 an hour) has none.
    static func from(status: Int, code: String?) -> RecoveryEmailError {
        switch code {
        case "wrong_password": return .wrongPassword
        case "reauth_required": return .passwordNeeded
        case "no_password": return .noPassword
        case "smtp_disabled": return .cannotSend
        case "rate_limited": return .tooManyTries
        default: break
        }
        switch status {
        case 503: return .cannotSend
        case 429: return .tooManyLinks
        case 409: return .taken
        case 400: return .invalid
        case 500: return .notSent
        default: return .other
        }
    }

    public var text: Translated {
        switch self {
        case .wrongPassword:
            Translated(
                fr: "Le mot de passe est faux.",
                en: "The password is wrong.",
                de: "Das Passwort ist falsch.",
                it: "La password è sbagliata.")
        case .passwordNeeded:
            Translated(
                fr: "Saisissez votre mot de passe pour continuer.",
                en: "Enter your password to continue.",
                de: "Geben Sie Ihr Passwort ein, um fortzufahren.",
                it: "Inserisci la password per continuare.")
        case .noPassword:
            // The web confirms with a passkey there; the phone cannot do it for this session.
            Translated(
                fr: "Ce compte se connecte sans mot de passe. Changez cette adresse dans Plimail sur le web.",
                en: "This account signs in without a password. Change this address in Plimail on the web.",
                de: "Dieses Konto meldet sich ohne Passwort an. Ändern Sie diese Adresse in Plimail im Web.",
                it: "Questo account accede senza password. Cambia questo indirizzo in Plimail sul web.")
        case .tooManyTries:
            Translated(
                fr: "Trop de tentatives de mot de passe. Réessayez plus tard.",
                en: "Too many password attempts. Try again later.",
                de: "Zu viele Passwortversuche. Versuchen Sie es später erneut.",
                it: "Troppi tentativi con la password. Riprova più tardi.")
        case .tooManyLinks:
            Translated(
                fr: "Vous avez demandé beaucoup de liens. Réessayez dans une heure.",
                en: "You have asked for a lot of links. Try again in an hour.",
                de: "Sie haben viele Links angefordert. Versuchen Sie es in einer Stunde erneut.",
                it: "Hai chiesto molti link. Riprova tra un'ora.")
        case .invalid:
            Translated(
                fr: "Cette adresse ne semble pas valide. Vérifiez-la.",
                en: "This address does not look valid. Check it.",
                de: "Diese Adresse scheint ungültig zu sein. Prüfen Sie sie.",
                it: "Questo indirizzo non sembra valido. Controllalo.")
        case .taken:
            Translated(
                fr: "Cette adresse est déjà utilisée par un autre compte.",
                en: "Another account already uses this address.",
                de: "Ein anderes Konto verwendet diese Adresse bereits.",
                it: "Un altro account usa già questo indirizzo.")
        case .cannotSend:
            Translated(
                fr: "Ce serveur ne peut pas envoyer d'e-mails pour le moment : le lien ne peut pas partir. Demandez à votre administrateur de régler l'envoi.",
                en: "This server cannot send email right now, so the link cannot go out. Ask your administrator to set up sending.",
                de: "Dieser Server kann gerade keine E-Mails senden, der Link kann also nicht verschickt werden. Bitten Sie Ihre Administration, den Versand einzurichten.",
                it: "Questo server al momento non può inviare e-mail, quindi il link non può partire. Chiedi al tuo amministratore di configurare l'invio.")
        case .notSent:
            Translated(
                fr: "Le lien n'a pas pu être envoyé. Vérifiez l'adresse et réessayez plus tard. Si cela dure, prévenez votre administrateur.",
                en: "The link could not be sent. Check the address and try again later. If it keeps happening, tell your administrator.",
                de: "Der Link konnte nicht gesendet werden. Prüfen Sie die Adresse und versuchen Sie es später erneut. Wenn es anhält, informieren Sie Ihre Administration.",
                it: "Non è stato possibile inviare il link. Controlla l'indirizzo e riprova più tardi. Se continua, avvisa il tuo amministratore.")
        case .other:
            Translated(
                fr: "Impossible d'enregistrer l'adresse. Réessayez dans un instant.",
                en: "Could not save the address. Try again in a moment.",
                de: "Die Adresse konnte nicht gespeichert werden. Versuchen Sie es gleich noch einmal.",
                it: "Impossibile salvare l'indirizzo. Riprova tra un attimo.")
        }
    }
}

/// The words of the page.
public enum RecoveryEmailText {
    public static let title = Translated(
        fr: "Adresse de secours",
        en: "Recovery address",
        de: "Wiederherstellungsadresse",
        it: "Indirizzo di recupero")
    public static let current = Translated(
        fr: "Adresse actuelle",
        en: "Current address",
        de: "Aktuelle Adresse",
        it: "Indirizzo attuale")
    public static let none = Translated(
        fr: "Aucune adresse de secours.",
        en: "No recovery address.",
        de: "Keine Wiederherstellungsadresse.",
        it: "Nessun indirizzo di recupero.")
    public static let add = Translated(
        fr: "Ajouter une adresse",
        en: "Add an address",
        de: "Adresse hinzufügen",
        it: "Aggiungi un indirizzo")
    public static let change = Translated(
        fr: "Changer l'adresse",
        en: "Change the address",
        de: "Adresse ändern",
        it: "Cambia indirizzo")
    public static let remove = Translated(
        fr: "Retirer l'adresse",
        en: "Remove the address",
        de: "Adresse entfernen",
        it: "Rimuovi l'indirizzo")
    public static let pendingLabel = Translated(
        fr: "Nouvelle adresse",
        en: "New address",
        de: "Neue Adresse",
        it: "Nuovo indirizzo")
    public static func pending(_ email: String) -> Translated {
        Translated(
            fr: "En attente : ouvrez le lien envoyé à \(email).",
            en: "Waiting: open the link sent to \(email).",
            de: "Ausstehend: Öffnen Sie den Link, der an \(email) gesendet wurde.",
            it: "In attesa: apri il link inviato a \(email).")
    }
    public static let resend = Translated(
        fr: "Renvoyer le lien",
        en: "Send the link again",
        de: "Link erneut senden",
        it: "Invia di nuovo il link")
    public static let cancelPending = Translated(
        fr: "Annuler la demande",
        en: "Cancel the request",
        de: "Anfrage abbrechen",
        it: "Annulla la richiesta")
    public static func sent(_ email: String) -> Translated {
        Translated(
            fr: "Lien envoyé à \(email). Ouvrez-le dans les 24 heures pour activer cette adresse. D'ici là, rien ne change.",
            en: "Link sent to \(email). Open it within 24 hours to turn this address on. Until then, nothing changes.",
            de: "Link an \(email) gesendet. Öffnen Sie ihn innerhalb von 24 Stunden, um diese Adresse zu aktivieren. Bis dahin ändert sich nichts.",
            it: "Link inviato a \(email). Aprilo entro 24 ore per attivare questo indirizzo. Fino ad allora non cambia nulla.")
    }
    public static let cancelled = Translated(
        fr: "Demande annulée.",
        en: "Request cancelled.",
        de: "Anfrage abgebrochen.",
        it: "Richiesta annullata.")
    public static let removed = Translated(
        fr: "Adresse de secours retirée.",
        en: "Recovery address removed.",
        de: "Wiederherstellungsadresse entfernt.",
        it: "Indirizzo di recupero rimosso.")
    public static let addTitle = Translated(
        fr: "Ajouter une adresse de secours",
        en: "Add a recovery address",
        de: "Wiederherstellungsadresse hinzufügen",
        it: "Aggiungi un indirizzo di recupero")
    public static let changeTitle = Translated(
        fr: "Changer l'adresse de secours",
        en: "Change the recovery address",
        de: "Wiederherstellungsadresse ändern",
        it: "Cambia l'indirizzo di recupero")
    public static let resendTitle = Translated(
        fr: "Renvoyer le lien",
        en: "Send the link again",
        de: "Link erneut senden",
        it: "Invia di nuovo il link")
    public static let explanation = Translated(
        fr: "Nous envoyons un lien de confirmation à cette adresse. Tant que vous ne l'avez pas ouvert, rien ne change.",
        en: "We send a confirmation link to this address. Until you open it, nothing changes.",
        de: "Wir senden einen Bestätigungslink an diese Adresse. Solange Sie ihn nicht geöffnet haben, ändert sich nichts.",
        it: "Inviamo un link di conferma a questo indirizzo. Finché non lo apri, non cambia nulla.")
    public static let email = Translated(
        fr: "Adresse e-mail",
        en: "Email address",
        de: "E-Mail-Adresse",
        it: "Indirizzo e-mail")
    public static let password = Translated(
        fr: "Mot de passe",
        en: "Password",
        de: "Passwort",
        it: "Password")
    public static let submit = Translated(
        fr: "Envoyer le lien",
        en: "Send the link",
        de: "Link senden",
        it: "Invia il link")
    public static let sameAsCurrent = Translated(
        fr: "C'est déjà votre adresse de secours.",
        en: "This is already your recovery address.",
        de: "Das ist bereits Ihre Wiederherstellungsadresse.",
        it: "È già il tuo indirizzo di recupero.")
    public static let ownMailbox = Translated(
        fr: "Cette adresse est une boîte connectée à ce Plimail. Si vous perdiez l'accès à Plimail, vous ne pourriez pas l'ouvrir. Une adresse ailleurs est plus sûre.",
        en: "This address is a mailbox connected to this Plimail. If you lost access to Plimail, you could not open it. An address elsewhere is safer.",
        de: "Diese Adresse ist ein mit diesem Plimail verbundenes Postfach. Wenn Sie den Zugang zu Plimail verlören, könnten Sie sie nicht öffnen. Eine Adresse anderswo ist sicherer.",
        it: "Questo indirizzo è una casella collegata a questo Plimail. Se perdessi l'accesso a Plimail, non potresti aprirla. Un indirizzo altrove è più sicuro.")
    public static let removeTitle = Translated(
        fr: "Retirer l'adresse de secours ?",
        en: "Remove the recovery address?",
        de: "Wiederherstellungsadresse entfernen?",
        it: "Rimuovere l'indirizzo di recupero?")
    public static let removeBody = Translated(
        fr: "Sans elle, vous ne pourrez plus retrouver votre compte par e-mail si vous perdez votre mot de passe, et vous ne recevrez plus d'avis de changement important.",
        en: "Without it, you could not get your account back by email if you lose your password, and you would no longer be warned of an important change.",
        de: "Ohne sie können Sie Ihr Konto bei einem verlorenen Passwort nicht per E-Mail zurückholen und werden bei wichtigen Änderungen nicht mehr gewarnt.",
        it: "Senza, non potrai ritrovare il tuo account via e-mail se perdi la password e non riceverai più avvisi su cambiamenti importanti.")
    public static let removeConfirm = Translated(
        fr: "Retirer",
        en: "Remove",
        de: "Entfernen",
        it: "Rimuovi")
    public static let loadError = Translated(
        fr: "Impossible de charger l'adresse de secours. Réessayez dans un instant.",
        en: "Could not load the recovery address. Try again in a moment.",
        de: "Die Wiederherstellungsadresse konnte nicht geladen werden. Versuchen Sie es gleich noch einmal.",
        it: "Impossibile caricare l'indirizzo di recupero. Riprova tra un attimo.")
    /// The group of the settings it is in.
    public static let security = Translated(fr: "Sécurité", en: "Security", de: "Sicherheit", it: "Sicurezza")
    /// Beside the row of the settings.
    public static let noneShort = Translated(fr: "Aucune", en: "None", de: "Keine", it: "Nessuno")
    public static let pendingShort = Translated(fr: "En attente", en: "Waiting", de: "Ausstehend", it: "In attesa")
}

extension RecoveryEmail {
    /// Looks like `a@b.c`: the server decides; this only keeps the button off for an empty or obviously partial entry.
    public static func looksLikeAddress(_ text: String) -> Bool {
        let parts = text.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, !text.trimmingCharacters(in: .whitespacesAndNewlines).contains(where: \.isWhitespace)
        else { return false }
        let domain = parts[1].split(separator: ".", omittingEmptySubsequences: false)
        return domain.count > 1 && domain.allSatisfy { !$0.isEmpty }
    }
}

extension PlimailClient {
    private static let recoveryPath = "/api/auth/profile/recovery-email"

    /// The recovery address; nil when the server has none to give (one before it).
    public func recoveryEmail() async throws -> RecoveryEmail? {
        let (status, data) = try await rawJSON(.get, Self.recoveryPath, operation: "auth_getRecoveryEmail")
        if status == 404 { return nil }
        guard status == 200, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw PlimailError.rejected("status\(status)", message: nil)
        }
        let address = { (key: String) in (json[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
        return RecoveryEmail(active: address("email"), pending: address("pendingEmail"))
    }

    /// Asks for another address (a link goes to it), or removes it with nil. The password proves who asks; none is needed to
    /// give the active address again, which drops the change waiting for its link. Throws a `RecoveryEmailError`.
    public func updateRecoveryEmail(_ email: String?, password: String? = nil) async throws {
        // Written by hand: the server tells an `email` that is null (removed) from one that is missing (refused).
        var body: [String: Any] = ["email": email ?? NSNull()]
        if let password, !password.isEmpty { body["currentPassword"] = password }
        let (status, data) = try await rawJSON(
            .patch, Self.recoveryPath, body: JSONSerialization.data(withJSONObject: body), operation: "auth_updateRecoveryEmail")
        guard status != 200 else { return }
        let code = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["code"] as? String
        throw RecoveryEmailError.from(status: status, code: code)
    }

    /// A call made by hand, for what the generated client cannot say or read: the status and the JSON. A refused session throws.
    func rawJSON(_ method: HTTPRequest.Method, _ path: String, body: Data? = nil, headers: [HTTPField.Name: String] = [:], operation: String) async throws -> (Int, Data) {
        try await signedIn {
            var request = HTTPRequest(method: method, scheme: nil, authority: nil, path: path)
            if body != nil { request.headerFields[.contentType] = "application/json" }
            for (name, value) in headers { request.headerFields[name] = value }
            let (response, answer) = try await AuthMiddleware(store: store).intercept(
                request, body: body.map { HTTPBody($0) }, baseURL: serverURL, operationID: operation
            ) { request, body, baseURL in
                try await transport.send(request, body: body, baseURL: baseURL, operationID: operation)
            }
            try ApiShapeMiddleware.verify(response, operationID: operation)
            if response.status.code == 401 { throw PlimailError.unauthorized(nil) }
            guard let answer else { return (response.status.code, Data()) }
            return (response.status.code, try await Data(collecting: answer, upTo: 1 << 20))
        }
    }
}
