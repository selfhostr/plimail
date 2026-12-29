public import Foundation
public import Observation
public import PlimailPhoneContacts

/// What iOS does with the contacts it is given (the app's `ContactProviderManager`; a stand-in in the tests).
public protocol PhoneContactsSystem: Sendable {
    /// Whether the person allows Plimail's contacts in the phone; also changed in the phone's own settings.
    func isEnabled() -> Bool
    /// May ask the person.
    func enable() async throws
    /// The contacts leave the phone.
    func disable() async throws
    /// Asks iOS to come and read what changed.
    func signal() async throws
}

/// Where the contacts are read from (`PlimailClient`).
public protocol PhoneContactsSource: Sendable {
    func phoneBooks() async throws -> [PhoneBook]
    func phoneContacts(in book: String) async throws -> [PhoneContactItem]
    /// Nil: the contact is gone.
    func phoneContactDetails(id: String, in book: String) async throws -> PhoneContactDetails?
}

/// « Afficher mes contacts dans le téléphone » (specs/mobile-phone-contacts.md): keeps the copy iOS reads up to date with the
/// server, one way only. Nothing of the phone's own contacts is read, here or anywhere in the app.
@MainActor @Observable
public final class PhoneContactsKeeper {
    public enum Refusal: Error { case denied }

    /// What the person chose, kept until the sign-out.
    private struct Choice: Codable, Equatable {
        /// The server and the user who turned it on: nobody else's contacts go into the phone for it.
        var owner: String
        /// The books left out: one added later shows by itself.
        var hidden: Set<String> = []
        /// The state of the copy iOS was last told of.
        var signalled: String?
    }

    public static let choiceKey = "phoneContacts"
    /// No more than one reading of the server in this time, unless forced.
    static let interval: TimeInterval = 5 * 60
    /// Contacts whose details are read in one pass in the background, where iOS gives half a minute.
    public static let backgroundDetails = 60
    static let foregroundDetails = 5000
    /// The details are written, and iOS told, each time this many were read.
    static let batch = 100

    /// Nil where iOS has no such thing (before iOS 18).
    @ObservationIgnored private let system: (any PhoneContactsSystem)?
    @ObservationIgnored private let store: PhoneContactsStore
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var running: (turn: Int, task: Task<Void, Never>)?
    @ObservationIgnored private var leaving: Task<Void, Never>?
    @ObservationIgnored private var lastRead: Date?
    /// Each turning on or off: an answer of iOS that comes after another choice is not followed.
    @ObservationIgnored private var decisions = 0

    public private(set) var isOn = false
    public private(set) var books: [PhoneBook] = []
    public private(set) var hiddenBooks: Set<String> = []

    public init(system: (any PhoneContactsSystem)?, store: PhoneContactsStore, defaults: UserDefaults) {
        self.system = system
        self.store = store
        self.defaults = defaults
    }

    /// Whether the setting has a place on this phone.
    public var isOffered: Bool { system != nil && store.isAvailable }

    private var choice: Choice? {
        get { defaults.data(forKey: Self.choiceKey).flatMap { try? JSONDecoder().decode(Choice.self, from: $0) } }
        set {
            if let newValue, let data = try? JSONEncoder().encode(newValue) {
                defaults.set(data, forKey: Self.choiceKey)
            } else {
                defaults.removeObject(forKey: Self.choiceKey)
            }
        }
    }

    // MARK: The setting

    public func turnOn(owner: String) async throws {
        guard let system, store.isAvailable else { return }
        decisions += 1
        let mine = decisions
        // A turning off still under way would undo this one.
        await leaving?.value
        try await system.enable()
        guard mine == decisions else { return }
        guard system.isEnabled() else { throw Refusal.denied }
        if choice?.owner != owner { choice = Choice(owner: owner) }
        lastRead = nil
        show()
    }

    /// Turned off, signed out, or another user: the copy is erased at once and the contacts leave the phone. The task ends when iOS
    /// answered; if the app is stopped before, `settle` does it at the next launch.
    @discardableResult
    public func forget() -> Task<Void, Never> {
        decisions += 1
        running?.task.cancel()
        running = nil
        choice = nil
        lastRead = nil
        books = []
        store.erase()
        show()
        guard let system else { return Task {} }
        let earlier = leaving
        let task = Task {
            await earlier?.value
            guard system.isEnabled() else { return }
            // iOS reads that nothing is left, then takes the source away.
            try? await system.signal()
            try? await system.disable()
        }
        leaving = task
        return task
    }

    public func setBook(_ id: String, shown: Bool) {
        guard var changed = choice else { return }
        if shown { changed.hidden.remove(id) } else { changed.hidden.insert(id) }
        choice = changed
        lastRead = nil
        show()
    }

    /// Puts the phone in agreement with the choice. `owner`: who is signed in, nil when nobody is. True when the contacts are to be
    /// kept up to date.
    @discardableResult
    public func settle(owner: String?) -> Bool {
        guard let system, store.isAvailable else { return false }
        guard let choice, choice.owner == owner else {
            if self.choice != nil || system.isEnabled() { forget() }
            return false
        }
        guard system.isEnabled() else {
            // Turned off in the phone's settings: nothing stays in the copy. The choice stays, for the day it is turned on there again.
            running?.task.cancel()
            running = nil
            lastRead = nil
            store.erase()
            show()
            return false
        }
        show()
        return true
    }

    private func show() {
        let choice = self.choice
        hiddenBooks = choice?.hidden ?? []
        isOn = choice != nil && system?.isEnabled() == true
    }

    // MARK: Reading the server

    /// Reads the books and writes what changed. One reading at a time: `force` (something was changed in the app) starts it again.
    public func refresh(owner: String, from source: any PhoneContactsSource, force: Bool = false, background: Bool = false) async {
        guard settle(owner: owner) else { return }
        if let running, !force { return await running.task.value }
        if !force, let lastRead, abs(lastRead.timeIntervalSinceNow) < Self.interval { return }
        running?.task.cancel()
        let turn = store.begin()
        let limit = background ? Self.backgroundDetails : Self.foregroundDetails
        let task = Task { await self.read(source, owner: owner, turn: turn, details: limit) }
        running = (turn, task)
        await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
        if running?.turn == turn { running = nil }
    }

    private func read(_ source: any PhoneContactsSource, owner: String, turn: Int, details limit: Int) async {
        let hidden = choice?.hidden ?? []
        var copy = await Self.load(store, owner: owner)
        if books != copy.books { books = copy.books }
        // A book just hidden leaves without waiting for the server.
        let before = copy
        copy.keepOnly { !hidden.contains($0) }
        guard await write(copy, over: before, turn: turn) else { return }

        // Out of reach, or refused: what the phone has stays.
        guard let found = try? await source.phoneBooks(), !Task.isCancelled else { return }
        var lists: [String: [PhoneContactItem]] = [:]
        var unread: Set<String> = []
        for book in found where !hidden.contains(book.id) {
            do {
                lists[book.id] = try await source.phoneContacts(in: book.id)
            } catch {
                unread.insert(book.id)
            }
            guard !Task.isCancelled else { return }
        }
        var next = copy
        next.update(books: found, lists: lists, unread: unread)
        guard await write(next, over: copy, turn: turn) else { return }
        books = found
        if unread.isEmpty { lastRead = .now }
        await readDetails(source, of: next, turn: turn, limit: limit)
    }

    /// The addresses, the birthdays and the photos, two contacts at a time. The first failure ends the pass; the next one goes on.
    private func readDetails(_ source: any PhoneContactsSource, of copy: PhoneContactsCopy, turn: Int, limit: Int) async {
        var copy = copy
        var waiting = Array(copy.waitingForDetails().prefix(limit))
        while !waiting.isEmpty, !Task.isCancelled {
            let batch = Array(waiting.prefix(Self.batch))
            waiting.removeFirst(batch.count)
            let (found, failed) = await Self.details(of: batch, from: source, photos: copy, store: store, turn: turn)
            var next = copy
            next.setDetails(found)
            guard await write(next, over: copy, turn: turn), !failed else { return }
            copy = next
        }
    }

    private typealias Wanted = (id: String, book: String, version: String)
    private typealias Found = (id: String, version: String, details: PhoneContactDetails, photo: String?)

    private nonisolated static func details(
        of wanted: [Wanted], from source: any PhoneContactsSource, photos copy: PhoneContactsCopy, store: PhoneContactsStore, turn: Int
    ) async -> (found: [Found], failed: Bool) {
        let kept = copy.contacts
        var found: [Found] = []
        for start in stride(from: 0, to: wanted.count, by: 2) {
            let first = wanted[start]
            let second = start + 1 < wanted.count ? wanted[start + 1] : nil
            async let one = details(of: first, from: source, photo: kept[first.id]?.photo, store: store, turn: turn)
            async let two = details(of: second, from: source, photo: second.flatMap { kept[$0.id]?.photo }, store: store, turn: turn)
            do {
                let both = try await [one, two]
                found += both.compactMap { $0 }
            } catch {
                return (found, true)
            }
        }
        return (found, false)
    }

    private nonisolated static func details(
        of wanted: Wanted?, from source: any PhoneContactsSource, photo old: String?, store: PhoneContactsStore, turn: Int
    ) async throws -> Found? {
        guard let wanted, let details = try await source.phoneContactDetails(id: wanted.id, in: wanted.book) else { return nil }
        var photo: String?
        if let data = details.photo { photo = try store.savePhoto(data, replacing: old, turn: turn) }
        return (wanted.id, wanted.version, details, photo)
    }

    // MARK: The copy

    private nonisolated static func load(_ store: PhoneContactsStore, owner: String) async -> PhoneContactsCopy {
        guard let copy = try? store.load(), copy.owner == owner else { return PhoneContactsCopy(owner: owner) }
        return copy
    }

    private nonisolated static func save(_ copy: PhoneContactsCopy, in store: PhoneContactsStore, turn: Int) async throws -> Bool {
        try store.save(copy, turn: turn)
    }

    /// iOS answers a position the copy no longer knows by emptying its list, fails, and reads the copy only when asked again.
    private func signal() async throws {
        do { try await system?.signal() } catch { try await system?.signal() }
    }

    /// Writes the copy when it changed, and tells iOS until it was told. False when the reading is over: another one began, the
    /// contacts were turned off, or the disk is full.
    private func write(_ copy: PhoneContactsCopy, over before: PhoneContactsCopy, turn: Int) async -> Bool {
        guard running?.turn == turn, !Task.isCancelled else { return false }
        if copy != before {
            guard (try? await Self.save(copy, in: store, turn: turn)) == true else { return false }
        }
        guard running?.turn == turn, choice?.signalled != copy.state, copy.revision > 0 else { return running?.turn == turn }
        do {
            try await signal()
            guard running?.turn == turn else { return false }
            choice?.signalled = copy.state
        } catch {
            // Told again at the next reading.
        }
        return running?.turn == turn
    }
}
