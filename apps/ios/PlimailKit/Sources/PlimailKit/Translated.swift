public import Foundation

/// A sentence in Plimail's four languages, in the web's own words (apps/web/src), so that a warning reads the same on every
/// screen. The app shows the one of the languages it declares: French alone today, and the others by themselves the day
/// the app declares them.
public struct Translated: Sendable, Hashable {
    public let fr: String
    public let en: String
    public let de: String
    public let it: String

    public init(fr: String, en: String, de: String, it: String) {
        self.fr = fr
        self.en = en
        self.de = de
        self.it = it
    }

    /// In the app's language.
    public var text: String { text(in: Bundle.main.preferredLocalizations.first ?? "en") }

    public func text(in language: String) -> String {
        switch language.prefix(2).lowercased() {
        case "fr": fr
        case "de": de
        case "it": it
        default: en
        }
    }
}

/// What the reader says of a mail's sender and of its OpenPGP content.
public enum MailWarning {
    /// `senderWarning` of the body: the server that received the mail reports a failure for its sender. One plain line.
    public static let senderNotConfirmed = Translated(
        fr: "Le serveur n'a pas pu confirmer que ce mail vient bien de cette adresse.",
        en: "The server couldn't confirm that this mail really comes from this address.",
        de: "Der Server konnte nicht bestätigen, dass diese E-Mail wirklich von dieser Adresse kommt.",
        it: "Il server non ha potuto confermare che questa e-mail provenga davvero da questo indirizzo.")

    /// The signature covers a part of what is shown.
    public static let partlySigned = Translated(
        fr: "Une partie seulement du message est signée : le reste a pu être ajouté par quelqu'un d'autre.",
        en: "Only part of the message is signed: the rest may have been added by someone else.",
        de: "Nur ein Teil der Nachricht ist signiert: Der Rest kann von jemand anderem hinzugefügt worden sein.",
        it: "Solo una parte del messaggio è firmata: il resto può essere stato aggiunto da qualcun altro.")

    /// A draft the web saved encrypted under the user's key: this phone does not write encrypted mail.
    public static let encryptedDraft = Translated(
        fr: "Ce brouillon est chiffré. Ouvrez-le dans Plimail sur le web, avec votre clé.",
        en: "This draft is encrypted. Open it in Plimail on the web, with your key.",
        de: "Dieser Entwurf ist verschlüsselt. Öffnen Sie ihn in Plimail im Web, mit Ihrem Schlüssel.",
        it: "Questa bozza è cifrata. Aprila in Plimail sul web, con la tua chiave.")

    /// The line of an encrypted mail or draft in a list, in place of the marker the server keeps there.
    public static let encryptedDraftPreview = Translated(
        fr: "Brouillon chiffré", en: "Encrypted draft", de: "Verschlüsselter Entwurf", it: "Bozza cifrata")
    public static let encryptedPreview = Translated(
        fr: "Message chiffré", en: "Encrypted message", de: "Verschlüsselte Nachricht", it: "Messaggio cifrato")
}

/// The language the app really shows, as the web's `currentLanguage()`: fr, en, de or it, and en for any other.
public enum AppLanguage {
    public static var current: String { code(of: Bundle.main.preferredLocalizations.first ?? "en") }

    /// `de-CH` is `de`; a language the app has no words for is `en`.
    public static func code(of language: String) -> String {
        let short = language.prefix(2).lowercased()
        return ["fr", "de", "it"].contains(short) ? short : "en"
    }

    /// The `Accept-Language` of the app's requests when the phone speaks none of the four: the app reads English, and so
    /// are the mails and pages the server writes itself. Nil otherwise: the system's own header stands.
    public static func requestHeader(preferred: [String] = Locale.preferredLanguages) -> String? {
        preferred.contains { ["fr", "en", "de", "it"].contains($0.prefix(2).lowercased()) } ? nil : "en"
    }
}
