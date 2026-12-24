public import Foundation
import PlimailShare

/// One item of the Keychain, or of a fake one in the tests.
protocol KeychainSlot: Sendable {
    func read() -> KeychainRead
    /// Changes the item in place, or adds it: never a moment without one.
    func write(_ data: Data) -> Bool
    func delete() -> Bool
}

enum KeychainRead: Equatable, Sendable {
    case found(Data)
    case missing
    /// It is there and cannot be read yet: the phone was not unlocked since it started.
    case locked
    /// Any other answer.
    case unreadable
}

/// Where the credential lives: in the app's own item, as always, or, for a device token, in the Keychain group the share
/// extension reads too (SharedSessionItem).
///
/// One rule makes every interruption safe: **while the app's own item is there, it is the session**, and the shared one a
/// copy that may be old. The own item is removed only once the shared one was written, read back and found the same. So:
///
/// - the move (`migrate`) can stop anywhere, fail anywhere and run again: until its last step nothing depends on it;
/// - a build signed without the group, or a cookie session, stays with the own item, as before;
/// - an older version of the app, put back after the move, does not see the shared item: it asks to sign in, once, and
///   writes its own item. The next newer version finds that one, which wins, and moves it over the old copy;
/// - a shared item for another server than the app's is not used (signed out of there by an older version).
struct SessionVault: Sendable {
    let own: any KeychainSlot
    /// Nil in a build without the group.
    let shared: (any KeychainSlot)?
    /// The server the app is signed in to.
    let server: @Sendable () -> URL?

    func load() -> Credential? {
        switch own.read() {
        case .found(let data): return try? JSONDecoder().decode(Credential.self, from: data)
        case .locked, .unreadable: return nil
        case .missing: break
        }
        guard case .found(let data)? = shared?.read(), let item = try? JSONDecoder().decode(SharedSessionItem.self, from: data),
            item.server.absoluteString == server()?.absoluteString
        else { return nil }
        return .deviceToken(item.token, origin: DeviceTokenOrigin(rawValue: item.origin) ?? .signIn)
    }

    /// There is a session, to be read once the phone is unlocked: nobody is signed out.
    var isLocked: Bool {
        switch own.read() {
        case .locked: true
        case .missing: shared?.read() == .locked
        case .found, .unreadable: false
        }
    }

    /// There is truly no session: nothing in the app's item, and nothing usable in the shared one. A locked or unreadable
    /// Keychain is not that: nobody may be signed out, and nothing erased, for a read that failed.
    var isAbsent: Bool {
        guard own.read() == .missing else { return false }
        switch shared?.read() ?? .missing {
        case .missing: return true
        case .found: return load() == nil
        case .locked, .unreadable: return false
        }
    }

    func save(_ credential: Credential?) {
        guard let credential, let data = try? JSONEncoder().encode(credential) else {
            _ = shared?.delete()
            _ = own.delete()
            return
        }
        if own.read() == .missing {
            if copy(credential) { return }
            // The old copy goes last: until the own item is there, it may be the only session.
            if own.write(data) { _ = shared?.delete() }
        } else {
            // The own item is the session: it changes first, then the move is tried again.
            _ = own.write(data)
            if copy(credential) { _ = own.delete() } else { _ = shared?.delete() }
        }
    }

    enum Migration: Equatable { case moved, nothingToMove, kept }

    /// Moves the own item to the group. At each launch: there is something to move once, or after a failure.
    @discardableResult
    func migrate() -> Migration {
        guard case .found(let data) = own.read() else { return .nothingToMove }
        guard let credential = try? JSONDecoder().decode(Credential.self, from: data), copy(credential),
            // Still the one that was copied.
            own.read() == .found(data)
        else { return .kept }
        // Not removed: both are the same, and the own one stays the session.
        return own.delete() ? .moved : .kept
    }

    /// Writes the shared item, reads it back and compares.
    private func copy(_ credential: Credential) -> Bool {
        guard let shared, let server = server(), case .deviceToken(let token, let origin) = credential,
            let data = try? JSONEncoder().encode(SharedSessionItem(token: token, origin: origin.rawValue, server: server))
        else { return false }
        return shared.write(data) && shared.read() == .found(data)
    }
}
