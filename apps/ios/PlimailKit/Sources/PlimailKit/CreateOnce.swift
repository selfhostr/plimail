public import Foundation

/// Why a creation ended without the thing being known to be there.
public enum CreateProblem: Error, Sendable, Equatable {
    /// No try had an answer: it may be there. Asked again, it goes with the same key and is not made twice.
    case noAnswer
    /// An earlier try made it, and it was deleted since. Asked again, it is made anew.
    case gone

    public func text(forContact: Bool) -> String { words(forContact: forContact).text }

    func words(forContact: Bool) -> Translated {
        switch self {
        case .noAnswer: forContact ? Self.contactNoAnswer : Self.eventNoAnswer
        case .gone: forContact ? Self.contactGone : Self.eventGone
        }
    }

    private static let eventNoAnswer = Translated(
        fr: "Le serveur n'a pas confirmé l'enregistrement. Réessayez : l'événement ne sera pas créé deux fois.",
        en: "The server did not confirm the save. Try again: the event will not be created twice.",
        de: "Der Server hat das Speichern nicht bestätigt. Versuchen Sie es erneut: Der Termin wird nicht zweimal erstellt.",
        it: "Il server non ha confermato il salvataggio. Riprova: l'evento non verrà creato due volte.")
    private static let eventGone = Translated(
        fr: "Cet événement a été créé, puis supprimé. Réessayez pour le créer à nouveau.",
        en: "This event was created, then deleted. Try again to create it anew.",
        de: "Dieser Termin wurde erstellt und dann gelöscht. Versuchen Sie es erneut, um ihn neu zu erstellen.",
        it: "Questo evento è stato creato, poi eliminato. Riprova per crearlo di nuovo.")
    private static let contactNoAnswer = Translated(
        fr: "Le serveur n'a pas confirmé l'enregistrement. Réessayez : le contact ne sera pas créé deux fois.",
        en: "The server did not confirm the save. Try again: the contact will not be created twice.",
        de: "Der Server hat das Speichern nicht bestätigt. Versuchen Sie es erneut: Der Kontakt wird nicht zweimal erstellt.",
        it: "Il server non ha confermato il salvataggio. Riprova: il contatto non verrà creato due volte.")
    private static let contactGone = Translated(
        fr: "Ce contact a été créé, puis supprimé. Réessayez pour le créer à nouveau.",
        en: "This contact was created, then deleted. Try again to create it anew.",
        de: "Dieser Kontakt wurde erstellt und dann gelöscht. Versuchen Sie es erneut, um ihn neu zu erstellen.",
        it: "Questo contatto è stato creato, poi eliminato. Riprova per crearlo di nuovo.")
}

/// What one try of a creation with a key ended in, when it is not an answer to show (specs/api/calendar.md#create-keys).
enum CreateRefusal: Error, Equatable {
    /// The server may have made it, or be making it: no answer, a 5xx, or `busy`.
    case doubt
    /// `create_changed`: an earlier try made it, with another content.
    case changed(id: String)
    /// `create_gone`: made, then deleted.
    case gone

    /// A 409; nil when it says nothing of the key.
    init?(code: String?, id: String?) {
        switch code {
        case "busy": self = .doubt
        case "create_gone": self = .gone
        case "create_changed":
            guard let id else { return nil }
            self = .changed(id: id)
        default: return nil
        }
    }

    /// Whether the server may have done what this failed call asked.
    static func leavesDoubt(_ error: any Error) -> Bool {
        if let refusal = error as? CreateRefusal { return refusal == .doubt }
        if let network = PlimailClient.networkError(error) { return network.code != .cancelled }
        if case PlimailError.rejected(let name, _) = error {
            return ["badGateway", "internalServerError", "gatewayTimeout", "undocumented"].contains(name)
        }
        return PlimailClient.isNoServer(error)
    }
}

/// One thing to create, however many times it is asked: every try carries the same `X-Idempotency-Key`, so that a lost answer
/// never makes a second one. One for each form: its key ends with it. The same rules as the web's (`app/createOnce.ts`).
///
/// An older server ignores the key without a word. It is asked whether it takes one (`createKeys` of `auth.me`, never a kept
/// answer) at each « save », and again just before each try this makes by itself.
@MainActor
public final class CreateOnce<Content: Sendable, Made: Sendable> {
    struct Steps {
        var takesKeys: @MainActor () async throws -> Bool
        var create: @MainActor (_ content: Content, _ key: String?) async throws -> Made
        /// Brings the thing an earlier try made to what is wanted now. Nil: it cannot be moved to where it is wanted, and is to
        /// be deleted and made anew there.
        var update: @MainActor (_ id: String, _ wanted: Content, _ tried: [Content]) async throws -> Made?
        var remove: @MainActor (_ id: String) async throws -> Void
    }

    private let steps: Steps
    /// The waits before the tries that follow the first one.
    private let pauses: [Duration]
    private var key = UUID().uuidString
    /// What was sent under the key without an answer.
    private var tried: [Content] = []
    /// The thing was asked to be deleted, to be made anew elsewhere.
    private var replacing = false
    /// The form is closed: a try under way ends, no other follows.
    fileprivate var closed = false

    init(steps: Steps, pauses: [Duration] = [.seconds(2), .seconds(5)]) {
        self.steps = steps
        self.pauses = pauses
    }

    /// Throws `CreateProblem`, `CancellationError` once the form is closed, or what the server refused.
    public func save(_ content: Content) async throws -> Made {
        var failure: (any Error)?
        for pause in [Duration.zero] + pauses {
            if pause > .zero { try await Task.sleep(for: pause) }
            let keyed: Bool
            do {
                keyed = try await steps.takesKeys()
            } catch {
                guard !tried.isEmpty, CreateRefusal.leavesDoubt(error) else { throw error }
                failure = error
                continue
            }
            if closed { throw CancellationError() }
            guard keyed else {
                // Never a second try by itself on such a server.
                if let failure { throw failure }
                return try await steps.create(content, nil)
            }
            do {
                return try await send(content)
            } catch {
                guard CreateRefusal.leavesDoubt(error) else { throw error }
                failure = error
            }
        }
        throw CreateProblem.noAnswer
    }

    private func send(_ content: Content, again: Bool = false) async throws -> Made {
        let id: String
        do {
            return try await steps.create(content, key)
        } catch CreateRefusal.gone {
            let wanted = replacing
            renew()
            guard wanted else { throw CreateProblem.gone }
            return try await send(content)
        } catch CreateRefusal.changed(let made) {
            id = made
        } catch {
            if CreateRefusal.leavesDoubt(error) { tried.append(content) }
            throw error
        }
        do {
            if let made = try await steps.update(id, content, tried) { return made }
            replacing = true
            try await steps.remove(id)
        } catch PlimailError.rejected("notFound", _) where !again {
            // The server knows best what became of it (another id after a sync, or deleted).
            return try await send(content, again: true)
        }
        renew()
        return try await send(content)
    }

    /// The key did its work: what comes next is another thing.
    private func renew() {
        key = UUID().uuidString
        tried = []
        replacing = false
    }
}

/// One opening of a form that creates or edits: the end of its save, which may come once it is closed, must not close the form
/// opened since. It holds the creation of its form, made at the first « save ».
@MainActor
public final class OpenForm<Content: Sendable, Made: Sendable> {
    public var isOpen = true { didSet { kept?.closed = !isOpen } }
    private var kept: CreateOnce<Content, Made>?

    public init() {}

    public func creation(_ make: () -> CreateOnce<Content, Made>) -> CreateOnce<Content, Made> {
        if let kept { return kept }
        let creation = make()
        creation.closed = !isOpen
        kept = creation
        return creation
    }
}

/// An event just made.
public struct MadeEvent: Sendable, Equatable {
    public let id: String
    /// What became of the mail to its guests.
    public let mail: EventMail
}

extension PlimailClient {
    /// The creation of one event.
    @MainActor
    public func eventCreation(calendars: [CalendarInfo]) -> CreateOnce<NewEvent, MadeEvent> {
        CreateOnce(steps: eventSteps(calendars: calendars))
    }

    @MainActor
    func eventSteps(calendars: [CalendarInfo]) -> CreateOnce<NewEvent, MadeEvent>.Steps {
        let accounts = Dictionary(calendars.map { ($0.id, $0.accountId) }, uniquingKeysWith: { first, _ in first })
        return .init(
            takesKeys: { try await self.takesCreateKeys() },
            create: { event, key in try await self.create(event, key: key) },
            update: { id, wanted, tried in
                var event = wanted
                // The colour of an earlier try is taken off, not left as it is.
                if event.colorChange == .unchanged, tried.contains(where: { $0.colorChange != .unchanged }) {
                    event.colorChange = .calendar
                }
                do {
                    let mail = try await self.update(eventId: id, event)
                    return MadeEvent(id: id, mail: mail)
                } catch PlimailError.rejected("badRequest", let message) {
                    // The server moves no event to another account: it says so with a 400 that has no code.
                    let account = accounts[wanted.calendarId]
                    if tried.contains(where: { accounts[$0.calendarId] != account }) { return nil }
                    throw PlimailError.rejected("badRequest", message: message)
                }
            },
            remove: { id in _ = try await self.deleteEvent(eventId: id) })
    }

    /// The creation of one contact.
    @MainActor
    public func contactCreation() -> CreateOnce<NewContact, Contact> { CreateOnce(steps: contactSteps()) }

    @MainActor
    func contactSteps() -> CreateOnce<NewContact, Contact>.Steps {
        .init(
            takesKeys: { try await self.takesCreateKeys() },
            create: { contact, key in try await self.create(contact, key: key) },
            update: { id, wanted, _ in try await self.rewrite(contactId: id, as: wanted) },
            remove: { id in try await self.deleteContact(id: id) })
    }

    /// Whether the server takes the key of a creation. Asked, never kept: it may be replaced by one that does not.
    func takesCreateKeys() async throws -> Bool {
        try await signedIn {
            switch try await client.authMe() {
            case .ok(let ok): return try ok.body.json.user.createKeys == true
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }
}
