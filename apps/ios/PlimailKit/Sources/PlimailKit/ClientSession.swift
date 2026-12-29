import Foundation

/// Which session a credential store holds: moves at each sign-in, and says when the last one has ended. A renewed token, a new
/// cookie or a changed password are the same session.
public final class SessionMark: @unchecked Sendable {
    // Recursive: a store's own lock is taken inside, never the other way round.
    fileprivate let lock = NSRecursiveLock()
    fileprivate var number = 0
    fileprivate var ended = false

    public init() {}
}

extension CredentialStore {
    /// Forgets the credential. The clients of this session send nothing more.
    public func endSession() {
        session.lock.withLock {
            session.ended = true
            save(nil)
        }
    }
}

/// The store as one client sees it: the credential of the person it was made for, or of the one who signed in with it, and
/// nothing once that person has left. Whatever it still learns then changes nothing for whoever is signed in now.
final class ClientSession: @unchecked Sendable {
    private let store: any CredentialStore
    /// Under the mark's lock.
    private var number: Int

    init(_ store: any CredentialStore) {
        self.store = store
        number = store.session.lock.withLock { store.session.number }
    }

    private func locked<T>(_ body: (SessionMark) -> T) -> T {
        let mark = store.session
        return mark.lock.withLock { body(mark) }
    }

    /// Somebody signed in since.
    var isPast: Bool { locked { $0.number != number } }

    /// The person left, and nobody signed in since.
    var isEnded: Bool { locked { $0.number == number && $0.ended } }

    func load() -> Credential? {
        locked { $0.number == number && !$0.ended ? store.load() : nil }
    }

    /// The first step of a sign-in: whatever was stored goes, and from now on this client is the one of whoever signs in.
    func start() {
        locked { mark in
            mark.number += 1
            mark.ended = false
            number = mark.number
            store.save(nil)
        }
    }

    /// A credential received: false, and not kept, when the session it belongs to is over.
    @discardableResult
    func save(_ credential: Credential) -> Bool {
        locked { mark in
            guard mark.number == number, !mark.ended else { return false }
            store.save(credential)
            return true
        }
    }

    /// The token of a completed sign-in: throws when somebody else signed in meanwhile.
    func signedIn(_ credential: Credential) throws {
        guard save(credential) else { throw Self.over }
    }

    /// The session is over, for this client's person only.
    func end() {
        locked { mark in
            guard mark.number == number else { return }
            store.endSession()
        }
    }

    /// The server refused the credential: the error to throw. For a person who already left it is a cancelled call, which no
    /// screen shows and which ends nobody's session.
    func refused(_ message: String? = nil) -> any Error {
        locked { mark in
            guard mark.number == number else { return Self.over }
            store.endSession()
            return PlimailError.unauthorized(message)
        }
    }

    /// Throws once somebody else has signed in: neither a request nor its answer is for them.
    func check() throws {
        if isPast { throw Self.over }
    }

    static var over: URLError { URLError(.cancelled) }
}
