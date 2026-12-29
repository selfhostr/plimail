public import Foundation
public import Observation

/// The moves of the person signed in that are not over (`KeptMove`): ends them when it is sure to make no second event, and
/// otherwise says where the event is and lets the person decide (specs/mobile-offline.md#an-event-being-moved).
@MainActor @Observable
public final class KeptMoves {
    /// What to say once, on whatever screen is shown.
    public enum Said: Sendable, Equatable {
        /// It is where it was wanted.
        case made(title: String, mail: EventMail, remindersSaved: Bool)
        /// Its form was just closed, and the server cannot be asked for now.
        case waiting(KeptMove)
    }

    /// The server remembers a key for 30 days.
    static let keyLife: TimeInterval = 29 * 86_400

    /// Those the person has to know of.
    public private(set) var notices: [KeptMove] = []
    @ObservationIgnored public var say: (@MainActor (Said) -> Void)?
    /// A form let go of a move: `resume` is to be called.
    @ObservationIgnored public var wake: (@MainActor () -> Void)?

    @ObservationIgnored private let store: KeptMoveStore
    @ObservationIgnored private let steps: CreateOnce<NewEvent, MadeEvent>.Steps
    @ObservationIgnored private let isThere: @MainActor (_ id: String) async throws -> Bool
    @ObservationIgnored private let now: @MainActor () -> Date
    /// Those a form or its save has in hand.
    @ObservationIgnored private var held: Set<UUID> = []
    @ObservationIgnored private var justLeft: Set<UUID> = []
    @ObservationIgnored private var pass: Task<Void, Never>?

    public convenience init(root: URL, client: PlimailClient, userId: String) {
        self.init(root: root, client: client, userId: userId, now: { .now })
    }

    init(root: URL, client: PlimailClient, userId: String, now: @escaping @MainActor () -> Date) {
        store = KeptMoveStore(root: root, server: client.serverURL, userId: userId)
        steps = client.eventSteps()
        isThere = { id in
            do {
                _ = try await client.eventReminders(eventId: id)
                return true
            } catch PlimailError.rejected("notFound", _) {
                return false
            }
        }
        self.now = now
    }

    /// At a sign-out.
    public static func purge(root: URL) { KeptMoveStore.purge(root: root) }

    /// At a sign-in: those of anybody else, or of another server, go unread.
    public static func keepOnly(root: URL, server: URL, userId: String) {
        KeptMoveStore.keepOnly(root: root, server: server, userId: userId)
    }

    // MARK: The forms

    var keeping: CreateOnce<NewEvent, MadeEvent>.Moves {
        .init(
            keep: { content, progress in
                // Once told, it stays the person's to decide; and this creation may arrive.
                var told: KeptMove.Notice? = self.store.move(progress.id)?.notice
                // Saved again from the notice of an original still there: the person decided, and the move starts again.
                if told == .stillThere { told = nil }
                let notice: KeptMove.Notice? = told != nil && progress.step == .creating ? .unsure : told
                try self.store.write(content, progress, notice: notice)
                self.held.insert(progress.id)
            },
            forget: { id in
                self.store.erase(id)
                self.held.remove(id)
                self.justLeft.remove(id)
                self.notices.removeAll { $0.id == id }
            },
            hold: { id, isHeld in
                if isHeld {
                    self.held.insert(id)
                    self.notices.removeAll { $0.id == id }
                } else if self.held.remove(id) != nil {
                    self.justLeft.insert(id)
                    self.wake?()
                }
            })
    }

    /// The person opens the form of a notice again: `creation` is its save, and holds the move until the form is closed.
    public func creation(of move: KeptMove) -> CreateOnce<NewEvent, MadeEvent> { creation(of: move, pauses: [.seconds(2), .seconds(5)]) }

    func creation(of move: KeptMove, pauses: [Duration]) -> CreateOnce<NewEvent, MadeEvent> {
        var steps = steps
        steps.moves = keeping
        if move.notice == .stillThere {
            return CreateOnce(
                steps: steps, pauses: pauses, startingAgain: move.progress, isKeyUsable: isRemembered(move.progress.originalKey))
        }
        return CreateOnce(
            steps: steps, pauses: pauses, ending: move.progress, content: move.content, isKeyUsable: isRemembered(move.progress.key))
    }

    /// The person closes a notice: what it is about is given up. One whose delete reached the server after all is told again,
    /// as deleted.
    public func dismiss(_ move: KeptMove) async {
        if move.notice == .stillThere, (try? await isThere(move.progress.originalId)) == false {
            guard store.move(move.id) != nil else { return }
            return tell(move, .removed)
        }
        store.erase(move.id)
        notices.removeAll { $0.id == move.id }
    }

    // MARK: Ending them

    /// At the launch, at each return and when the network comes back. `isOpen`: the same person is signed in and the app is not
    /// locked; asked before anything is read, sent or shown. `retrying`: the person asks for those a refusal stopped too.
    public func resume(retrying: Bool = false, while isOpen: @escaping @MainActor () -> Bool) async {
        let before = pass
        let mine = Task { @MainActor in
            await before?.value
            guard isOpen() else { return }
            for move in self.store.all() {
                await self.end(move.id, retrying: retrying, isOpen)
            }
        }
        pass = mine
        await mine.value
    }

    /// Before a sign-out: tries until none is left that time alone may end, `limit` at most.
    public func finish(within limit: Duration = .seconds(5), while isOpen: @escaping @MainActor () -> Bool) async {
        let until = ContinuousClock.now + limit
        await Bounded.finish(within: limit) {
            await self.resume(retrying: true, while: isOpen)
            while isOpen(), self.left().contains(where: { $0.notice == nil }) {
                try? await Task.sleep(for: .milliseconds(500))
                guard ContinuousClock.now < until else { return }
                await self.resume(while: isOpen)
            }
        }
    }

    /// What a sign-out would lose.
    public func left() -> [KeptMove] { store.all().filter { $0.notice != .stillThere } }

    private func end(_ id: UUID, retrying: Bool, _ isOpen: @escaping @MainActor () -> Bool) async {
        /// Still to be done by this pass, and allowed.
        let isMine: @MainActor () -> Bool = { isOpen() && !self.held.contains(id) && self.store.move(id) != nil }
        guard isMine(), var move = store.move(id) else { return }
        let wasJustLeft: Bool = justLeft.remove(id) != nil
        let isTold: Bool = move.notice == .removed || move.notice == .unsure
        if isTold, !(retrying && move.notice == .removed) { return show(move) }
        do {
            let isUntouched = try await isThere(move.progress.originalId)
            guard isMine() else { return }
            if isUntouched { return tell(move, .stillThere) }
            // Said to be there, then gone: by the delete that came late, or by the person. It is not made anew by itself.
            if move.notice == .stillThere { return tell(move, .removed) }

            let wasSent: Bool = move.progress.step == .creating
            let unknown: KeptMove.Notice = wasSent ? .unsure : .removed
            let isKnown: Bool = isRemembered(move.progress.key) && (wasSent || isRemembered(move.progress.originalKey))
            guard isKnown, !move.progress.isUntold else { return tell(move, unknown) }
            let takesKeys = try await steps.takesKeys()
            guard isMine() else { return }
            guard takesKeys else { return tell(move, unknown) }
            if !wasSent {
                let original = try await originalNotice(move)
                guard isMine() else { return }
                if let original { return tell(move, original) }
            }
            move.progress.step = .creating
            try? store.write(move.content, move.progress, notice: move.notice)
            try await create(move, wasSent: wasSent)
        } catch {
            // No answer, `busy`, or a session that ended: nothing is known. The next occasion asks again.
            guard isMine() else { return }
            if move.notice != nil { show(move) } else if wasJustLeft { say?(.waiting(move)) }
        }
    }

    /// A 404 of the id is not enough: a sync gives an event another id, and one whose reminders cannot be read is a 404 too. The
    /// server knows by the key that made it. That key makes nothing: it made the original, which the app heard of. Nil: it is gone.
    private func originalNotice(_ move: KeptMove) async throws -> KeptMove.Notice? {
        do {
            _ = try await steps.create(move.content, move.progress.originalKey.value)
            return .stillThere
        } catch CreateRefusal.gone {
            return nil
        } catch CreateRefusal.changed {
            return .stillThere
        } catch let refusal as PlimailError {
            // What is wanted now is refused before the key is looked at (its calendar is gone): so would its creation be.
            try Self.checkRefusal(refusal)
            return .removed
        }
    }

    /// Throws again what is not a refusal of the server.
    private static func checkRefusal(_ error: PlimailError) throws {
        guard case .rejected = error, !CreateRefusal.leavesDoubt(error) else { throw error }
    }

    /// One try. Throws when nothing is known of it.
    private func create(_ move: KeptMove, wasSent: Bool) async throws {
        do {
            let made = try await steps.create(move.content, move.progress.key.value)
            let done = await steps.complete(move.content, made)
            store.erase(move.id)
            notices.removeAll { $0.id == move.id }
            say?(.made(title: move.title, mail: done.mail, remindersSaved: done.remindersSaved))
        } catch CreateRefusal.gone {
            tell(move, .removed)
        } catch CreateRefusal.changed {
            tell(move, .unsure)
        } catch let refusal as PlimailError {
            try Self.checkRefusal(refusal)
            // After a try without an answer, a refusal says nothing of what that one left.
            guard !wasSent else { return tell(move, .unsure) }
            var refused = move
            refused.progress.step = .notCreated
            tell(refused, .removed)
        }
    }

    private func isRemembered(_ key: MoveProgress.Key) -> Bool { now().timeIntervalSince(key.at) < Self.keyLife }

    private func tell(_ move: KeptMove, _ notice: KeptMove.Notice) {
        var told = move
        told.notice = notice
        try? store.write(told.content, told.progress, notice: notice)
        show(told)
    }

    private func show(_ move: KeptMove) {
        if let index = notices.firstIndex(where: { $0.id == move.id }) { notices[index] = move } else { notices.append(move) }
    }
}
