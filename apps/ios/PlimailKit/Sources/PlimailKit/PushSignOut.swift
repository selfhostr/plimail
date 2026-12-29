import Foundation

/// The order in which a phone forgets the notifications of whoever leaves: the phone first and at once, then the instance, the
/// relay last, whose answer nobody waits for. Whoever signs in next is registered after that: the relay gives a phone it still
/// knows the registration it had, which an old request to forget would take away.
@MainActor public final class PushSignOut {
    /// Moves at each sign-out and at each sign-in: what one session started keeps nothing in the next.
    public private(set) var session = 0
    private var leaving: Task<Void, Never>?

    public init() {}

    public func signedIn() { session += 1 }

    /// The screens of who left are gone: what they started since `leave` keeps nothing either.
    public func screensGone() { session += 1 }

    /// `forget`: what goes at once. `clear`: what has to ask iOS; it erases nothing more once `isStillOut` says no. `instance` and
    /// `relay` are told of the registration that was there. The task returned ends before the relay is asked.
    @discardableResult
    public func leave(
        _ install: PushMemory.Install?, forget: @MainActor () -> Void,
        clear: @escaping @MainActor (_ isStillOut: @escaping @MainActor () -> Bool) async -> Void,
        instance: @escaping @MainActor (_ id: String) async -> Void,
        relay: @escaping @MainActor (PushMemory.Install) async -> Void
    ) -> Task<Void, Never> {
        session += 1
        let mine = session
        forget()
        let phone = Task { @MainActor in
            await clear { self.session == mine }
            if let install { await instance(install.id) }
        }
        let before = leaving
        leaving = Task { @MainActor in
            await before?.value
            await phone.value
            if let install { await relay(install) }
        }
        return phone
    }

    /// Returns once nothing of the sessions before is left to undo. False when the session changed meanwhile.
    public func settled() async -> Bool {
        let mine = session
        await leaving?.value
        return session == mine
    }
}
