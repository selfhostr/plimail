public import Foundation

#if canImport(CommonCrypto)
import CommonCrypto
#endif
#if canImport(Security)
import Security
#endif

/// Where the verifier lives: one small secret, outside any backup.
public protocol SecretStore: Sendable {
    func load() -> Data?
    /// Nil deletes. Returns whether the change was made: a count that cannot be written is not a count.
    @discardableResult func save(_ data: Data?) -> Bool
}

/// The lock's PIN checked on the phone, for when the server cannot be reached (specs/mobile-offline.md). After an unlock
/// the server accepted, the phone keeps a salted slow hash of the PIN (PBKDF2-HMAC-SHA256), never the PIN, in the
/// Keychain only (`WhenUnlockedThisDeviceOnly`). It is used only when the server does not answer; a server that answers
/// always decides.
///
/// Wrong tries are written before each check and survive a restart. The fifth wrong one forgets the verifier and says
/// to erase, as the server signs the device out. Only a server unlock (`enroll`) or the right PIN clears the count.
public struct PinVerifier: Sendable {
    public enum Check: Equatable, Sendable {
        case accepted
        case wrong(remaining: Int)
        /// The fifth wrong PIN: sign out and erase the kept mail.
        case eraseNow
        /// No verifier: this phone never saw a server unlock.
        case unavailable
    }

    public static let maxWrong = 5
    public static let defaultRounds = 600_000

    private struct Record: Codable {
        var salt: Data
        var hash: Data
        var rounds: Int
        var wrong: Int
    }

    /// Counts the erasures (`forget`): a slow `enroll` or `check` that began before one writes nothing after it.
    private final class Generation: @unchecked Sendable {
        private let lock = NSLock()
        private var count = 0
        var current: Int { lock.withLock { count } }
        /// Erases, and makes every write begun before it void.
        func forget(_ erase: () -> Void) { lock.withLock { count += 1; erase() } }
        /// Writes only if no erasure happened since `ticket`.
        @discardableResult func write(since ticket: Int, _ change: () -> Bool) -> Bool {
            lock.withLock { count == ticket ? change() : false }
        }
    }

    /// What `enroll` needs to know about the moment it was asked for: an erasure after it voids the write.
    public struct Ticket: Sendable { fileprivate let value: Int }

    private let store: any SecretStore
    private let generation = Generation()
    private let rounds: Int
    private let derive: @Sendable (_ pin: String, _ salt: Data, _ rounds: Int) -> Data?

    public init(
        store: any SecretStore, rounds: Int = PinVerifier.defaultRounds,
        derive: @escaping @Sendable (String, Data, Int) -> Data? = PinVerifier.pbkdf2
    ) {
        self.store = store
        self.rounds = rounds
        self.derive = derive
    }

    public var isEnrolled: Bool { record() != nil }

    /// Take it when the PIN is accepted, before the slow work is handed to another thread.
    public func ticket() -> Ticket { Ticket(value: generation.current) }

    /// The server accepted this PIN: keep its verifier, with a clean count. A sign-out (`forget`) after the `ticket`
    /// (taken here when none is given) makes it write nothing.
    public func enroll(pin: String, since ticket: Ticket? = nil) {
        let ticket = ticket ?? self.ticket()
        var salt = Data(count: 16)
        for index in 0..<salt.count { salt[index] = UInt8.random(in: 0...255) }
        guard let hash = derive(pin, salt, rounds),
            let data = try? JSONEncoder().encode(Record(salt: salt, hash: hash, rounds: rounds, wrong: 0))
        else { return forget() }
        // A failed write leaves no verifier at all rather than an old one.
        let written = generation.write(since: ticket.value) { store.save(data) }
        if !written, generation.current == ticket.value { forget() }
    }

    /// The PIN's change or removal, the sign-out and a refused session.
    public func forget() {
        generation.forget { store.save(nil) }
    }

    /// The server refused a PIN (in time or late): the phone's count rises too, so that the tries add up (four offline, then
    /// four online would be eight). It never erases: online the server decides the sign-out; the phone erases at a wrong
    /// try made offline.
    public func recordServerRefusal() {
        let ticket = generation.current
        guard var kept = record() else { return }
        kept.wrong += 1
        if let data = try? JSONEncoder().encode(kept) { generation.write(since: ticket) { store.save(data) } }
    }

    /// The owner proved who they are another way (Face ID, Touch ID): the count starts again.
    public func clearCount() {
        let ticket = generation.current
        guard var kept = record(), kept.wrong != 0 else { return }
        kept.wrong = 0
        if let data = try? JSONEncoder().encode(kept) { generation.write(since: ticket) { store.save(data) } }
    }

    public func check(pin: String) -> Check {
        let ticket = generation.current
        guard var kept = record() else { return .unavailable }
        // Written before the check, so that stopping the app in the middle of it does not give the try back.
        kept.wrong += 1
        guard let data = try? JSONEncoder().encode(kept), generation.write(since: ticket, { store.save(data) })
        else { return .unavailable }
        guard let hash = derive(pin, kept.salt, kept.rounds) else { return .unavailable }
        if Self.same(hash, kept.hash) {
            kept.wrong = 0
            // A reset that cannot be written would leave the count full for the next launch, which would erase everything on
            // the next try: no verifier is better. This unlock stands; the next one the server accepts makes another.
            let reset = (try? JSONEncoder().encode(kept)).map { data in generation.write(since: ticket) { store.save(data) } } ?? false
            if !reset { forget() }
            return .accepted
        }
        if kept.wrong >= Self.maxWrong {
            forget()
            return .eraseNow
        }
        return .wrong(remaining: Self.maxWrong - kept.wrong)
    }

    private func record() -> Record? {
        store.load().flatMap { try? JSONDecoder().decode(Record.self, from: $0) }
    }

    /// Takes as long for any two values of one length.
    private static func same(_ a: Data, _ b: Data) -> Bool {
        guard a.count == b.count else { return false }
        return zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }

    public static let pbkdf2: @Sendable (String, Data, Int) -> Data? = { pin, salt, rounds in
        #if canImport(CommonCrypto)
        var out = Data(count: 32)
        let pinBytes = Array(pin.utf8)
        let status = out.withUnsafeMutableBytes { outBytes in
            salt.withUnsafeBytes { saltBytes in
                CCKeyDerivationPBKDF(
                    CCPBKDFAlgorithm(kCCPBKDF2), pinBytes.map { Int8(bitPattern: $0) }, pinBytes.count,
                    saltBytes.bindMemory(to: UInt8.self).baseAddress, salt.count,
                    CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), UInt32(rounds),
                    outBytes.bindMemory(to: UInt8.self).baseAddress, 32)
            }
        }
        return status == Int32(kCCSuccess) ? out : nil
        #else
        return nil
        #endif
    }
}

/// In memory, for the tests.
public final class MemorySecretStore: SecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var data: Data?
    public init() {}
    public func load() -> Data? { lock.withLock { data } }
    @discardableResult public func save(_ data: Data?) -> Bool {
        lock.withLock { self.data = data }
        return true
    }
}

#if canImport(Security)
/// The Keychain item of the phone's PIN verifier: this device only, readable while it is unlocked, no iCloud.
public struct KeychainSecretStore: SecretStore {
    private let service: String
    private let account: String

    public init(service: String = "plimail.pin-verifier", account: String = "verifier") {
        self.service = service
        self.account = account
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: account, kSecAttrSynchronizable as String: false]
    }

    public func load() -> Data? {
        var query = query
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        return SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess ? item as? Data : nil
    }

    @discardableResult public func save(_ data: Data?) -> Bool {
        guard let data else {
            let status = SecItemDelete(query as CFDictionary)
            return status == errSecSuccess || status == errSecItemNotFound
        }
        let updated = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if updated == errSecSuccess { return true }
        guard updated == errSecItemNotFound else { return false }
        var attributes = query
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
    }
}
#endif
