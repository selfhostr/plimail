import Foundation

// What the assistant looks at by itself for an answer, and what it asks to look at (specs/api/ai.md, « Other mails »). The words
// are the web's (apps/web/src/screens/ai/strings.ts).

/// `event: read`: what the model read, one of the kinds. One this app does not know is not shown.
public enum AiRead: Sendable, Hashable {
    case mail(id: String, subject: String?)
    case event(id: String, title: String?)
    case attachment(messageId: String, part: String, name: String)
    /// The first and the last day, `YYYY-MM-DD`.
    case calendar(from: String, to: String)
    case calendarSearch(String)
    case inbox(AiInboxList)
    case contact(String)

    static func parse(_ json: [String: Any]) -> AiRead? {
        let filled = { (value: Any?) in (value as? String).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 } }
        if let m = json["message"] as? [String: Any], let id = m["id"] as? String { return .mail(id: id, subject: filled(m["subject"])) }
        if let e = json["event"] as? [String: Any], let id = e["eventId"] as? String {
            return .event(id: id + "|" + (e["recurrenceId"] as? String ?? ""), title: filled(e["summary"]))
        }
        if let a = json["attachment"] as? [String: Any], let name = a["name"] as? String {
            return .attachment(messageId: a["messageId"] as? String ?? "", part: a["part"] as? String ?? "", name: FileNames.shown(name))
        }
        if let c = json["calendar"] as? [String: Any], let from = c["from"] as? String, let to = c["to"] as? String {
            return .calendar(from: from, to: to)
        }
        if let list = (json["inbox"] as? String).flatMap(AiInboxList.init(rawValue:)) { return .inbox(list) }
        if let words = json["contact"] as? String { return .contact(words) }
        if let words = json["calendarSearch"] as? String { return .calendarSearch(words) }
        return nil
    }

    /// `days`: how the screen writes a period of the calendar.
    public func text(days: (_ from: String, _ to: String) -> String) -> String {
        switch self {
        case .mail(_, let subject): AiLookupText.read(subject ?? AiLookupText.noSubject.text).text
        case .event(_, let title): AiLookupText.read(title ?? AiLookupText.untitled.text).text
        case .attachment(_, _, let name): AiLookupText.read(name).text
        case .calendar(let from, let to): AiLookupText.calendar(days(from, to)).text
        case .calendarSearch(let words): AiLookupText.searchedCalendar(words).text
        case .inbox(let list): list.text.text
        case .contact(let words): AiLookupText.contacts(words).text
        }
    }

    public var symbol: String {
        switch self {
        case .mail: "envelope"
        case .event, .calendar: "calendar"
        case .attachment: "paperclip"
        case .calendarSearch, .contact: "magnifyingglass"
        case .inbox: "tray"
        }
    }
}

public enum AiInboxList: String, Sendable, Hashable {
    case unread, waiting

    public var text: Translated {
        switch self {
        case .unread: Translated(fr: "Mails non lus", en: "Unread emails", de: "Ungelesene E-Mails", it: "Mail non lette")
        case .waiting:
            Translated(fr: "Mails sans réponse", en: "Emails without an answer", de: "Unbeantwortete E-Mails", it: "Mail senza risposta")
        }
    }
}

/// `event: ask`: what the model wanted to look up in the user's other mails, and did not. The same question goes again with
/// `otherMails` when the user allows it, for that question alone.
public struct AiAsk: Sendable, Hashable {
    public var searches: [String]
    public var inbox: AiInboxList?

    public init(searches: [String], inbox: AiInboxList? = nil) {
        self.searches = searches
        self.inbox = inbox
    }

    /// Nil when it names nothing: there is nothing to allow.
    static func parse(_ json: [String: Any]) -> AiAsk? {
        let ask = AiAsk(
            searches: (json["searches"] as? [Any] ?? []).compactMap { $0 as? String },
            inbox: (json["inbox"] as? String).flatMap(AiInboxList.init(rawValue:)))
        return ask.searches.isEmpty && ask.inbox == nil ? nil : ask
    }

    public var text: Translated {
        let wants = { (open: String, close: String, pick: (Translated) -> String) in
            (searches + (inbox.map { [pick($0.text)] } ?? [])).map { open + $0 + close }.joined(separator: ", ")
        }
        return Translated(
            fr: "L'assistant voudrait aussi chercher dans vos autres mails : \(wants("« ", " »", \.fr)).",
            en: "The assistant would also like to look in your other emails: \(wants("“", "”", \.en)).",
            de: "Der Assistent möchte auch in Ihren anderen E-Mails suchen: \(wants("„", "“", \.de)).",
            it: "L'assistente vorrebbe cercare anche nelle altre tue e-mail: \(wants("«", "»", \.it)).")
    }
}

public enum AiLookupText {
    public static let allow = Translated(
        fr: "Chercher dans mes mails", en: "Search my mail", de: "In meinen E-Mails suchen", it: "Cerca nelle mie e-mail")
    /// The list of what was read, for a screen reader.
    public static let reads = Translated(
        fr: "Consulté par l'assistant", en: "Looked up by the assistant", de: "Vom Assistenten nachgesehen", it: "Consultato dall'assistente")

    public static func searched(_ query: String) -> Translated {
        Translated(fr: "Recherche : \(query)", en: "Search: \(query)", de: "Suche: \(query)", it: "Ricerca: \(query)")
    }

    static let noSubject = Translated(fr: "(sans objet)", en: "(no subject)", de: "(kein Betreff)", it: "(senza oggetto)")
    static let untitled = Translated(fr: "(sans titre)", en: "(no title)", de: "(ohne Titel)", it: "(senza titolo)")
    static func read(_ name: String) -> Translated {
        Translated(fr: "Lu : \(name)", en: "Read: \(name)", de: "Gelesen: \(name)", it: "Letto: \(name)")
    }
    static func calendar(_ days: String) -> Translated {
        Translated(fr: "Agenda, \(days)", en: "Calendar, \(days)", de: "Kalender, \(days)", it: "Agenda, \(days)")
    }
    static func searchedCalendar(_ words: String) -> Translated {
        Translated(
            fr: "Recherche dans l'agenda : \(words)", en: "Calendar search: \(words)", de: "Suche im Kalender: \(words)",
            it: "Ricerca nell'agenda: \(words)")
    }
    static func contacts(_ words: String) -> Translated {
        Translated(fr: "Contacts : \(words)", en: "Contacts: \(words)", de: "Kontakte: \(words)", it: "Contatti: \(words)")
    }
}
