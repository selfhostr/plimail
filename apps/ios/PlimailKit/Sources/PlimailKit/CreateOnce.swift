public import Foundation

/// Why a creation ended without the thing being known to be there.
public enum CreateProblem: Error, Sendable, Equatable {
    /// No try had an answer: it may be there. Asked again, it goes with the same key and is not made twice.
    case noAnswer
    /// An earlier try made it, and it was deleted since. Asked again, it is made anew.
    case gone
    /// An earlier try had no answer, and the server takes no key any more to say what became of it. Asked again, it is made.
    case cannotTell
    /// It is to be moved, and the phone could not keep it meanwhile (`KeptMove`): it was left where it is.
    case notKept

    public func text(forContact: Bool) -> String { words(forContact: forContact).text }

    func words(forContact: Bool) -> Translated {
        switch self {
        case .noAnswer: forContact ? Self.contactNoAnswer : Self.eventNoAnswer
        case .gone: forContact ? Self.contactGone : Self.eventGone
        case .cannotTell: forContact ? Self.contactCannotTell : Self.eventCannotTell
        case .notKept: forContact ? Self.contactNotKept : Self.eventNotKept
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
    private static let eventNotKept = Translated(
        fr: "L'événement n'a pas été déplacé : l'iPhone n'a pas pu en garder une copie. Libérez de l'espace, puis réessayez.",
        en: "The event was not moved: the iPhone could not keep a copy of it. Free up some space, then try again.",
        de: "Der Termin wurde nicht verschoben: Das iPhone konnte keine Kopie davon aufbewahren. Geben Sie Speicherplatz frei und versuchen Sie es erneut.",
        it: "L'evento non è stato spostato: l'iPhone non ha potuto conservarne una copia. Libera spazio, poi riprova.")
    private static let contactNotKept = Translated(
        fr: "Le contact n'a pas été déplacé : l'iPhone n'a pas pu en garder une copie. Libérez de l'espace, puis réessayez.",
        en: "The contact was not moved: the iPhone could not keep a copy of it. Free up some space, then try again.",
        de: "Der Kontakt wurde nicht verschoben: Das iPhone konnte keine Kopie davon aufbewahren. Geben Sie Speicherplatz frei und versuchen Sie es erneut.",
        it: "Il contatto non è stato spostato: l'iPhone non ha potuto conservarne una copia. Libera spazio, poi riprova.")
    private static let eventCannotTell = Translated(
        fr: "Le premier envoi est resté sans réponse et Plimail ne peut pas vérifier si l'événement est déjà dans cet agenda. Enregistrez de nouveau pour l'ajouter quand même.",
        en: "The first attempt got no answer and Plimail cannot check whether the event is already in this calendar. Save again to add it anyway.",
        de: "Der erste Versuch blieb ohne Antwort und Plimail kann nicht prüfen, ob der Termin bereits in diesem Kalender steht. Speichern Sie erneut, um ihn trotzdem hinzuzufügen.",
        it: "Il primo invio è rimasto senza risposta e Plimail non può verificare se l'evento è già in questo calendario. Salva di nuovo per aggiungerlo comunque.")
    private static let contactCannotTell = Translated(
        fr: "Le premier envoi est resté sans réponse et Plimail ne peut pas vérifier si le contact existe déjà. Enregistrez de nouveau pour l'ajouter quand même.",
        en: "The first attempt got no answer and Plimail cannot check whether the contact already exists. Save again to add it anyway.",
        de: "Der erste Versuch blieb ohne Antwort und Plimail kann nicht prüfen, ob der Kontakt bereits existiert. Speichern Sie erneut, um ihn trotzdem hinzuzufügen.",
        it: "Il primo invio è rimasto senza risposta e Plimail non può verificare se il contatto esiste già. Salva di nuovo per aggiungerlo comunque.")
}

/// It was deleted where it was, to be made anew where it is wanted, and that is not done, or not known to be. Asked again, it is
/// created.
public struct CreateRemoved: Error {
    /// A creation sent since had no answer: it may be where it is wanted.
    public let unsure: Bool
    /// How the last try ended.
    public let cause: any Error

    /// Whether `cause` is a refusal, which tells what to change before the next save.
    public var isRefused: Bool { cause is PlimailError }

    public func text(forContact: Bool) -> String { words(forContact: forContact).text }

    func words(forContact: Bool) -> Translated {
        if forContact { return unsure ? Self.contactUnsure : Self.contactRemoved }
        return unsure ? Self.eventUnsure : Self.eventRemoved
    }

    private static let eventRemoved = Translated(
        fr: "L'événement a été retiré de son premier agenda et n'est pas encore dans l'agenda choisi. Enregistrez-le de nouveau.",
        en: "The event was removed from its first calendar and is not in the chosen calendar yet. Save it again.",
        de: "Der Termin wurde aus seinem ersten Kalender entfernt und steht noch nicht im gewählten Kalender. Speichern Sie ihn erneut.",
        it: "L'evento è stato rimosso dal suo primo calendario e non è ancora in quello scelto. Salvalo di nuovo.")
    private static let eventUnsure = Translated(
        fr: "L'événement a été retiré de son premier agenda, et le serveur n'a pas confirmé son ajout à l'agenda choisi. Vérifiez cet agenda avant de l'enregistrer de nouveau.",
        en: "The event was removed from its first calendar, and the server did not confirm that it was added to the chosen one. Check that calendar before saving it again.",
        de: "Der Termin wurde aus seinem ersten Kalender entfernt, und der Server hat das Hinzufügen zum gewählten Kalender nicht bestätigt. Prüfen Sie diesen Kalender, bevor Sie ihn erneut speichern.",
        it: "L'evento è stato rimosso dal suo primo calendario e il server non ha confermato l'aggiunta a quello scelto. Controlla quel calendario prima di salvarlo di nuovo.")
    private static let contactRemoved = Translated(
        fr: "Le contact a été retiré de son premier carnet et n'est pas encore dans le carnet choisi. Enregistrez-le de nouveau.",
        en: "The contact was removed from its first address book and is not in the chosen address book yet. Save it again.",
        de: "Der Kontakt wurde aus seinem ersten Adressbuch entfernt und steht noch nicht im gewählten Adressbuch. Speichern Sie ihn erneut.",
        it: "Il contatto è stato rimosso dalla sua prima rubrica e non è ancora in quella scelta. Salvalo di nuovo.")
    private static let contactUnsure = Translated(
        fr: "Le contact a été retiré de son premier carnet, et le serveur n'a pas confirmé son ajout au carnet choisi. Vérifiez ce carnet avant de l'enregistrer de nouveau.",
        en: "The contact was removed from its first address book, and the server did not confirm that it was added to the chosen one. Check that address book before saving it again.",
        de: "Der Kontakt wurde aus seinem ersten Adressbuch entfernt, und der Server hat das Hinzufügen zum gewählten Adressbuch nicht bestätigt. Prüfen Sie dieses Adressbuch, bevor Sie ihn erneut speichern.",
        it: "Il contatto è stato rimosso dalla sua prima rubrica e il server non ha confermato l'aggiunta a quella scelta. Controlla quella rubrica prima di salvarlo di nuovo.")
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
        if let network = PlimailClient.networkError(error) { return network.code != .cancelled && !neverSent(error) }
        if case PlimailError.rejected(let name, _) = error {
            return ["badGateway", "internalServerError", "gatewayTimeout", "serviceUnavailable", "undocumented"].contains(name)
        }
        return PlimailClient.isNoServer(error)
    }

    /// Whether no connection was ever made for this failed call: nothing left the phone.
    static func neverSent(_ error: any Error) -> Bool {
        guard let network = PlimailClient.networkError(error) else { return false }
        let codes: [URLError.Code] = [.notConnectedToInternet, .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost]
        return codes.contains(network.code)
    }
}

/// Where a move is: something deleted where it was, to be made anew where it is wanted. Kept on the phone with the content
/// (`KeptMove`), it is ended or told after the app was killed.
struct MoveProgress: Sendable, Codable, Equatable {
    enum Step: String, Sendable, Codable {
        /// The delete is about to be sent, or was; nothing that was sent can have made the thing anew.
        case notCreated
        /// It is deleted; the creation is about to be sent, or was and may have made it.
        case creating
    }

    struct Key: Sendable, Codable, Equatable {
        var value = UUID().uuidString
        /// Not later than its first use.
        var at = Date.now
    }

    var id = UUID()
    /// What is deleted, and the key that made it: the server tells by the key whether it is gone, or under another id.
    var originalId: String
    var originalKey: Key
    /// The key of the creation to come.
    var key = Key()
    var step = Step.notCreated
    /// A creation was sent without a key: another one could make a second item.
    var isUntold = false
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
        var idOf: @MainActor (Made) -> String
        /// Brings the thing an earlier try made to what is wanted now. Nil: it cannot be moved to where it is wanted, and is to
        /// be deleted and made anew there.
        var update: @MainActor (_ id: String, _ wanted: Content, _ tried: [Content]) async throws -> Made?
        var remove: @MainActor (_ id: String) async throws -> Void
        /// What is left once it is made (the reminders of an event).
        var complete: @MainActor (_ content: Content, _ made: Made) async -> Made = { $1 }
        var moves: Moves?
    }

    /// What keeps a move on the phone.
    struct Moves {
        /// Throws when it could not be written.
        var keep: @MainActor (_ content: Content, _ move: MoveProgress) throws -> Void
        /// It is over.
        var forget: @MainActor (_ id: UUID) -> Void
        /// Whether a form or a save has it in hand: nothing else goes on with it then.
        var hold: @MainActor (_ id: UUID, _ isHeld: Bool) -> Void
    }

    private let steps: Steps
    /// The waits before the tries that follow the first one.
    private let pauses: [Duration]
    private var key = MoveProgress.Key()
    /// What was sent without an answer, to create it or to change it.
    private var tried: [Content] = []
    /// The id of what an earlier try made, once the server named it.
    private var made: String?
    /// The thing was asked to be deleted, to be made anew elsewhere, and that had no answer.
    private var removing = false
    /// It was deleted so, and is not known to be made anew.
    private var removed = false
    /// The server no longer knows the key: sent again, it would make a second item.
    private var isKeyForgotten = false
    /// A try had no answer, and nothing can tell what became of it: it had no key, or the server takes none any more.
    private var untold = false
    /// The form is closed: a try under way ends, no other follows.
    fileprivate var closed = false { didSet { letGo() } }
    private var saving = false
    /// The move under way, as the phone keeps it.
    private var move: MoveProgress?

    init(steps: Steps, pauses: [Duration] = [.seconds(2), .seconds(5)]) {
        self.steps = steps
        self.pauses = pauses
    }

    /// The end of a move that another run of the app, or another form, began: `content` was to be made, and what it replaces is
    /// deleted. `isKeyUsable`: the server still remembers its key.
    convenience init(steps: Steps, pauses: [Duration] = [.seconds(2), .seconds(5)], ending move: MoveProgress, content: Content, isKeyUsable: Bool) {
        self.init(steps: steps, pauses: pauses)
        self.move = move
        removed = true
        let wasSent: Bool = move.step == .creating
        if isKeyUsable {
            key = move.key
            tried = wasSent ? [content] : []
            untold = move.isUntold
        } else {
            untold = wasSent || move.isUntold
        }
        letGo()
    }

    /// The same for a move whose original was said to be still there: it is changed where it is or, wanted on another account,
    /// deleted and made anew. `isKeyUsable`: the server still remembers the key that made it.
    convenience init(steps: Steps, pauses: [Duration] = [.seconds(2), .seconds(5)], startingAgain move: MoveProgress, isKeyUsable: Bool) {
        self.init(steps: steps, pauses: pauses)
        var again = move
        // One that was never sent is made when it is needed: the server counts its days from then.
        if again.step == .notCreated { again.key = MoveProgress.Key() }
        self.move = again
        key = again.originalKey
        isKeyForgotten = !isKeyUsable
        made = again.originalId
        untold = again.isUntold
        // Its delete may have been sent, and may still arrive.
        removing = true
        letGo()
    }

    /// The phone keeps a move that is not over.
    var isKept: Bool { move != nil && steps.moves != nil }

    private func letGo() {
        guard let move else { return }
        steps.moves?.hold(move.id, !closed || saving)
    }

    /// The thing is there, or may be, in whole or in part. False: nothing that was sent can have made it, whatever the last
    /// failure is (the question before the first try, or no network).
    var mayBeThere: Bool { untold || begun }
    /// An earlier try with the key made it, or may have.
    private var begun: Bool { made != nil || !tried.isEmpty }

    /// Throws `CreateProblem`, `CreateRemoved`, `CancellationError` once the form is closed, or what the server refused.
    public func save(_ content: Content) async throws -> Made {
        saving = true
        defer {
            saving = false
            letGo()
        }
        // What is wanted last is what the phone keeps, even when nothing can be sent.
        if let move { try? steps.moves?.keep(content, move) }
        do {
            let made = try await attempts(content)
            removed = false
            let done = await steps.complete(content, made)
            forgetMove()
            return done
        } catch {
            guard removed else { throw error }
            throw CreateRemoved(unsure: mayBeThere, cause: error)
        }
    }

    private func attempts(_ content: Content) async throws -> Made {
        var failure: (any Error)?
        for pause in [Duration.zero] + pauses {
            if pause > .zero { try await Task.sleep(for: pause) }
            if closed { throw CancellationError() }
            var keyed = true
            do {
                // What is there already is changed by its id: no key is needed.
                if made == nil { keyed = try await steps.takesKeys() }
            } catch {
                guard begun || removed, CreateRefusal.leavesDoubt(error) || CreateRefusal.neverSent(error) else { throw error }
                failure = error
                continue
            }
            if closed { throw CancellationError() }
            guard keyed else {
                // Never a second try on such a server without the person asking: it would make two.
                guard tried.isEmpty else { throw cannotTell() }
                keepCreating(content, hasKey: false)
                do {
                    return try await steps.create(content, nil)
                } catch {
                    if LateFailure(error) == .unsure { untold = true }
                    throw error
                }
            }
            do {
                if let made { return try await finish(made, content) }
                return try await send(content)
            } catch {
                // Without a network, this try changes nothing to the doubt an earlier one left, nor to what was deleted.
                let stillInDoubt: Bool = (begun || removed) && CreateRefusal.neverSent(error)
                guard stillInDoubt || CreateRefusal.leavesDoubt(error) else { throw error }
                failure = error
            }
        }
        throw CreateProblem.noAnswer
    }

    private func send(_ content: Content) async throws -> Made {
        let id: String
        keepCreating(content, hasKey: true)
        do {
            return try await steps.create(content, key.value)
        } catch CreateRefusal.gone {
            renew()
            removed = false
            throw CreateProblem.gone
        } catch CreateRefusal.changed(let named) {
            id = named
        } catch {
            if LateFailure(error) == .unsure { tried.append(content) } else if tried.isEmpty { keepRefused(content) }
            throw error
        }
        made = id
        removed = false
        return try await finish(id, content)
    }

    /// Brings what an earlier try made to `content`, by its id. Never by the creation again: an update whose answer was lost may
    /// have changed the item, and the server would still say « created » to the content it was made with.
    private func finish(_ id: String, _ content: Content, again: Bool = false) async throws -> Made {
        var deleting: Bool = removing
        do {
            if let done = try await change(id, content) {
                removing = false
                return done
            }
            deleting = true
            try keepDeleting(id, content)
            try await remove(id)
        } catch PlimailError.rejected("notFound", _) where !again {
            // Another id after a sync, or deleted: the server knows by the key.
            if let now = try await idNow(content) {
                made = now
                return try await finish(now, content, again: true)
            }
            guard deleting else {
                // Not deleted by this move: there is none any more.
                forgetMove()
                renew()
                throw CreateProblem.gone
            }
        }
        // Kept until it is made anew: the next tries, and the next saves, create it.
        renew()
        removed = true
        return try await send(content)
    }

    private func remove(_ id: String) async throws {
        do {
            try await steps.remove(id)
        } catch {
            if LateFailure(error) == .unsure { removing = true }
            // Refused, and never sent before: it is where it was.
            if !removing, case PlimailError.rejected(let name, _) = error, name != "notFound" { forgetMove() }
            throw error
        }
    }

    // MARK: The move kept on the phone

    /// Before anything is deleted. Not written: nothing is deleted.
    private func keepDeleting(_ id: String, _ content: Content) throws {
        guard let moves = steps.moves else { return }
        var next = move ?? MoveProgress(originalId: id, originalKey: key)
        // The key of an earlier creation of this move made what is deleted now.
        if next.key == key { next.key = MoveProgress.Key() }
        next.originalId = id
        next.originalKey = key
        next.step = .notCreated
        do { try moves.keep(content, next) } catch { throw CreateProblem.notKept }
        move = next
    }

    /// Before each creation: it is `content` that is wanted now. Not written, it is sent all the same: what is on the phone still
    /// names the key, and waiting would leave the thing nowhere.
    private func keepCreating(_ content: Content, hasKey: Bool) {
        guard var next = move else { return }
        next.key = key
        next.step = .creating
        if !hasKey { next.isUntold = true }
        try? steps.moves?.keep(content, next)
        move = next
    }

    /// The creation was refused, or never left, and none before it can have made the thing.
    private func keepRefused(_ content: Content) {
        guard var next = move, !next.isUntold else { return }
        next.step = .notCreated
        try? steps.moves?.keep(content, next)
        move = next
    }

    private func forgetMove() {
        guard let done = move else { return }
        move = nil
        steps.moves?.forget(done.id)
    }

    /// Asked again, it is a first try.
    private func cannotTell() -> CreateProblem {
        renew()
        removed = false
        untold = true
        return .cannotTell
    }

    private func change(_ id: String, _ content: Content) async throws -> Made? {
        do {
            return try await steps.update(id, content, tried)
        } catch {
            // It may hold this too from now on.
            if LateFailure(error) == .unsure { tried.append(content) }
            throw error
        }
    }

    /// The id of what the key made; nil when it is deleted. Its answer says nothing of what the item holds now.
    private func idNow(_ content: Content) async throws -> String? {
        // Without a key it would be one more.
        guard !isKeyForgotten, try await steps.takesKeys() else { throw cannotTell() }
        do {
            let there = try await steps.create(content, key.value)
            return steps.idOf(there)
        } catch CreateRefusal.gone {
            return nil
        } catch CreateRefusal.changed(let id) {
            return id
        }
    }

    /// The key did its work: what comes next is another thing.
    private func renew() {
        // What replaces a deleted item has its key already, on the phone.
        if let move, move.step == .notCreated, move.originalKey == key { key = move.key } else { key = MoveProgress.Key() }
        isKeyForgotten = false
        tried = []
        made = nil
        removing = false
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

    /// The phone keeps the move of this form's save: `KeptMoves` ends it, or says what became of it.
    public var isKept: Bool { kept?.isKept ?? false }

    /// What to say outside the form of a save that failed; nil while the form is open and says it.
    public func late(_ error: any Error) -> LateFailure? {
        if isOpen { return nil }
        if let removed = error as? CreateRemoved { return removed.unsure ? .removedUnsure : .removed }
        // Made by an earlier try, then deleted by somebody: never "nothing was changed".
        if let problem = error as? CreateProblem, problem == .gone { return .unsure }
        // A creation knows better than its last failure what may have arrived.
        guard let kept else { return LateFailure(error) }
        return kept.mayBeThere ? .unsure : .failed
    }
}

/// An event just made.
public struct MadeEvent: Sendable, Equatable {
    public let id: String
    /// What became of the mail to its guests.
    public let mail: EventMail
    public var remindersSaved = true
}

extension PlimailClient {
    /// The creation of one event, with its reminders. `moves`: where it is kept while it is in no calendar.
    @MainActor
    public func eventCreation(keptIn moves: KeptMoves?) -> CreateOnce<NewEvent, MadeEvent> {
        var steps = eventSteps()
        steps.moves = moves?.keeping
        return CreateOnce(steps: steps)
    }

    @MainActor
    func eventSteps() -> CreateOnce<NewEvent, MadeEvent>.Steps {
        .init(
            takesKeys: { try await self.takesCreateKeys() },
            create: { event, key in try await self.create(event, key: key) },
            idOf: { $0.id },
            update: { id, wanted, tried in
                var event = wanted
                // The colour of an earlier try is taken off, not left as it is.
                if event.colorChange == .unchanged, tried.contains(where: { $0.colorChange != .unchanged }) {
                    event.colorChange = .calendar
                }
                do {
                    let mail = try await self.update(eventId: id, event)
                    return MadeEvent(id: id, mail: mail)
                } catch PlimailError.rejected(PlimailError.otherAccount, _) {
                    // It is deleted on this code alone: any other refusal leaves it as it is.
                    return nil
                }
            },
            remove: { id in _ = try await self.deleteEvent(eventId: id) },
            complete: { event, made in
                guard !event.reminders.isEmpty else { return made }
                var done = made
                do {
                    try await self.setEventReminders(eventId: made.id, event.reminders, scope: "all")
                } catch {
                    done.remindersSaved = false
                }
                return done
            })
    }

    /// The creation of one contact. It is never deleted to be made anew: the form names no address book.
    @MainActor
    public func contactCreation() -> CreateOnce<NewContact, Contact> { CreateOnce(steps: contactSteps()) }

    @MainActor
    func contactSteps() -> CreateOnce<NewContact, Contact>.Steps {
        .init(
            takesKeys: { try await self.takesCreateKeys() },
            create: { contact, key in try await self.create(contact, key: key) },
            idOf: { $0.id },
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
