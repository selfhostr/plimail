import Foundation
import PlimailKitTesting
import PlimailPhoneContacts
import Testing

@testable import PlimailKit

private final class FakeSystem: PhoneContactsSystem, @unchecked Sendable {
    private let lock = NSLock()
    private var _enabled = false
    private var _signals = 0
    private var _allows = true
    private var _disables = true
    private var _failures = 0

    var enabled: Bool {
        get { lock.withLock { _enabled } }
        set { lock.withLock { _enabled = newValue } }
    }
    var allows: Bool {
        get { lock.withLock { _allows } }
        set { lock.withLock { _allows = newValue } }
    }
    /// False: the app is stopped before iOS could be told.
    var disables: Bool {
        get { lock.withLock { _disables } }
        set { lock.withLock { _disables = newValue } }
    }
    /// The next signals that fail.
    var failures: Int {
        get { lock.withLock { _failures } }
        set { lock.withLock { _failures = newValue } }
    }
    var signals: Int { lock.withLock { _signals } }

    func isEnabled() -> Bool { enabled }
    func enable() async throws { if allows { enabled = true } }
    func disable() async throws { if disables { enabled = false } }
    func signal() async throws {
        let fails = lock.withLock {
            guard _failures > 0 else { return false }
            _failures -= 1
            return true
        }
        if fails { throw Unreachable() }
        lock.withLock { _signals += 1 }
    }
}

private struct Unreachable: Error {}

private actor FakeSource: PhoneContactsSource {
    var books: [PhoneBook]? = [
        PhoneBook(id: "work", name: "Clients", account: "Bureau"), PhoneBook(id: "family", name: "Famille", account: "Bureau"),
    ]
    var people: [String: [String]] = ["work": ["Anne Roux"], "family": ["Bruno Roux"]]
    private(set) var listed = 0
    private(set) var detailed: [String] = []
    private var gate: CheckedContinuation<Void, Never>?
    private var holds = false

    func set(books: [PhoneBook]?) { self.books = books }
    func set(_ names: [String], in book: String) { people[book] = names }
    func hold() { holds = true }
    func isHeld() -> Bool { gate != nil }
    func release() {
        holds = false
        gate?.resume()
        gate = nil
    }

    func phoneBooks() async throws -> [PhoneBook] {
        listed += 1
        guard let books else { throw Unreachable() }
        return books
    }

    func phoneContacts(in book: String) async throws -> [PhoneContactItem] {
        if holds { await withCheckedContinuation { gate = $0 } }
        return (people[book] ?? []).map { name in
            var contact = PhoneContact()
            contact.setFullName(name)
            contact.phones = [PhoneContact.Value("+41 \(name.count)")]
            return PhoneContactItem(id: name, version: "1", contact: contact)
        }
    }

    func phoneContactDetails(id: String, in book: String) async throws -> PhoneContactDetails? {
        detailed.append(id)
        return PhoneContactDetails(birthday: "1980-02-03")
    }
}

@MainActor
private struct Phone {
    let system = FakeSystem()
    let source = FakeSource()
    let store = PhoneContactsStore(
        folder: FileManager.default.temporaryDirectory.appendingPathComponent("keeper-\(UUID().uuidString)"))
    let defaults: UserDefaults
    let keeper: PhoneContactsKeeper

    init() {
        let name = "plimail-tests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: name)!
        keeper = PhoneContactsKeeper(system: system, store: store, defaults: defaults)
    }

    func turnOn() async throws {
        try await keeper.turnOn(owner: "me")
        await keeper.refresh(owner: "me", from: source)
    }

    var names: [String] { ((try? store.load()) ?? nil)?.contacts.keys.sorted() ?? [] }
    var hasFiles: Bool { FileManager.default.fileExists(atPath: store.folder!.path) }
}

@MainActor @Suite struct PhoneContactsKeeping {
    @Test func offNothingIsReadNorWritten() async {
        let phone = Phone()
        await phone.keeper.refresh(owner: "me", from: phone.source, force: true)
        #expect(!phone.keeper.isOn && !phone.hasFiles)
        #expect(await phone.source.listed == 0)
    }

    @Test func turnedOnEveryBookShowsWithItsDetails() async throws {
        let phone = Phone()
        try await phone.turnOn()
        #expect(phone.keeper.isOn)
        #expect(phone.names == ["Anne Roux", "Bruno Roux"])
        #expect(try phone.store.load()?.contacts["Anne Roux"]?.birthday == "1980-02-03")
        #expect(phone.system.signals > 0)
        #expect(phone.keeper.books.map(\.id) == ["work", "family"])
    }

    @Test func aRefusalLeavesItOff() async {
        let phone = Phone()
        phone.system.allows = false
        await #expect(throws: PhoneContactsKeeper.Refusal.self) { try await phone.keeper.turnOn(owner: "me") }
        #expect(!phone.keeper.isOn && !phone.hasFiles)
    }

    @Test func theNextReadingBringsTheChangesAndTellsIOSOnlyThen() async throws {
        let phone = Phone()
        try await phone.turnOn()
        let told = phone.system.signals
        await phone.keeper.refresh(owner: "me", from: phone.source, force: true)
        #expect(phone.system.signals == told, "nothing changed")
        await phone.source.set(["Dora Roux"], in: "work")
        await phone.keeper.refresh(owner: "me", from: phone.source, force: true)
        #expect(phone.names == ["Bruno Roux", "Dora Roux"])
        #expect(phone.system.signals > told)
        #expect(await phone.source.detailed.filter { $0 == "Bruno Roux" }.count == 1, "details are read once")
    }

    @Test func iOSIsAskedAgainUntilItHasReadTheCopy() async throws {
        let phone = Phone()
        phone.system.failures = 1
        try await phone.turnOn()
        #expect(phone.system.signals > 0, "at once after an expired position")
        await phone.source.set(["Dora Roux"], in: "work")
        phone.system.failures = 100
        await phone.keeper.refresh(owner: "me", from: phone.source, force: true)
        phone.system.failures = 0
        let told = phone.system.signals
        await phone.keeper.refresh(owner: "me", from: phone.source, force: true)
        #expect(phone.system.signals > told, "nothing new, but it was never told")
    }

    @Test func aServerOutOfReachTakesNothingAway() async throws {
        let phone = Phone()
        try await phone.turnOn()
        await phone.source.set(books: nil)
        await phone.keeper.refresh(owner: "me", from: phone.source, force: true)
        #expect(phone.names.count == 2)
    }

    @Test func aHiddenBookLeavesEvenWithoutTheServer() async throws {
        let phone = Phone()
        try await phone.turnOn()
        await phone.source.set(books: nil)
        phone.keeper.setBook("work", shown: false)
        await phone.keeper.refresh(owner: "me", from: phone.source, force: true)
        #expect(phone.names == ["Bruno Roux"])
    }

    @Test func turnedOffOrSignedOutEverythingGoes() async throws {
        let phone = Phone()
        try await phone.turnOn()
        let leaving = phone.keeper.forget()
        #expect(!phone.hasFiles && !phone.keeper.isOn, "at once")
        await leaving.value
        #expect(!phone.system.enabled)
        #expect(phone.defaults.data(forKey: PhoneContactsKeeper.choiceKey) == nil)
    }

    @Test func aSignOutDuringAReadingLeavesNothing() async throws {
        let phone = Phone()
        try await phone.turnOn()
        await phone.source.hold()
        let reading = Task { await phone.keeper.refresh(owner: "me", from: phone.source, force: true) }
        while !(await phone.source.isHeld()) { await Task.yield() }
        await phone.keeper.forget().value
        await phone.source.release()
        await reading.value
        #expect(!phone.hasFiles && !phone.system.enabled)
    }

    @Test func somebodyElseSignedInGetsNothingOfIt() async throws {
        let phone = Phone()
        try await phone.turnOn()
        await phone.keeper.refresh(owner: "somebody else", from: phone.source)
        #expect(!phone.hasFiles && !phone.keeper.isOn)
    }

    @Test func aSignOutCutShortEndsAtTheNextLaunch() async throws {
        let phone = Phone()
        try await phone.turnOn()
        phone.system.disables = false
        await phone.keeper.forget().value
        #expect(phone.system.enabled)
        phone.system.disables = true
        let next = PhoneContactsKeeper(system: phone.system, store: phone.store, defaults: phone.defaults)
        #expect(!next.settle(owner: nil))
        await next.forget().value
        #expect(!phone.system.enabled)
    }

    @Test func turnedOffInThePhonesSettingsTheCopyGoesAndComesBackWithIt() async throws {
        let phone = Phone()
        try await phone.turnOn()
        phone.system.enabled = false
        await phone.keeper.refresh(owner: "me", from: phone.source)
        #expect(!phone.keeper.isOn && !phone.hasFiles)
        phone.system.enabled = true
        await phone.keeper.refresh(owner: "me", from: phone.source)
        #expect(phone.keeper.isOn && phone.names.count == 2)
    }

    @Test func anIPhoneWithoutItHasNoSetting() {
        let phone = Phone()
        #expect(phone.keeper.isOffered)
        #expect(!PhoneContactsKeeper(system: nil, store: phone.store, defaults: phone.defaults).isOffered)
        #expect(!PhoneContactsKeeper(system: phone.system, store: PhoneContactsStore(folder: nil), defaults: phone.defaults).isOffered)
    }
}

@Suite struct PhoneContactsOfTheServer {
    private func signedIn() async throws -> PlimailClient {
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: FixtureTransport())
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        return client
    }

    @Test func theBooksThenTheContactsOfPlimail() async throws {
        let books = try await signedIn().phoneBooks()
        #expect(books.map(\.name) == ["Clients", "Famille", ""])
        #expect(books.last?.id == PhoneBook.ownId)
    }

    @Test func aCardIsWhole() async throws {
        let client = try await signedIn()
        let book = try #require(try await client.phoneBooks().first)
        let items = try await client.phoneContacts(in: book.id)
        let nadia = try #require(items.first)
        #expect(nadia.contact.given == "Nadia" && nadia.contact.family == "Keller")
        #expect(nadia.contact.phones == [PhoneContact.Value("+41 27 555 01 01", kinds: ["work"])])
        #expect(items[1].contact.fullName.isEmpty && items[1].contact.organization == "Garage du Pont")
        let details = try #require(try await client.phoneContactDetails(id: nadia.id, in: book.id))
        #expect(details.addresses.first?.city == "Sion" && details.birthday == "1980-02-03")
        #expect(details.photo != nil)
        #expect(try await client.phoneContactDetails(id: "none", in: book.id) == nil)
    }

    @Test func theCollectedAddressesStayOut() async throws {
        let client = try await signedIn()
        let own = try await client.phoneContacts(in: PhoneBook.ownId)
        let collected = try await client.contacts(collected: true).contacts
        #expect(!own.isEmpty && !collected.isEmpty)
        #expect(Set(own.map(\.id)).isDisjoint(with: collected.map(\.id)))
    }
}
