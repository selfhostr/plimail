public import Foundation

/// Which faces and fingers may open the app in the PIN's place: those the phone knew when the PIN was last accepted. iOS gives a
/// value that changes when one is added or removed (`evaluatedPolicyDomainState`); then the PIN is asked for once, and accepted
/// it makes the new ones known. Somebody who knows the phone's code could otherwise add their own finger and read the mail.
///
/// Nothing here needs the network: a known face opens the app offline as before (specs/mobile-offline.md), and the PIN that
/// is asked for offline is checked by `PinVerifier`. An update of the app keeps the value; if one of iOS changes it, the PIN is
/// asked for once, never in a loop.
public struct BiometryGuard: Sendable {
    public enum Verdict: Sendable, Equatable {
        case known
        /// Nothing is kept yet (the first lock since the update that brought this, or since the sign-in): they open the app, and
        /// become the known ones.
        case first
        /// Not those of the last accepted PIN.
        case changed
    }

    /// No state of iOS is this one: the next biometry waits for a PIN.
    private static let nobody = Data("nobody".utf8)
    private let store: any SecretStore

    public init(store: any SecretStore) { self.store = store }

    /// `state`: iOS's now. When iOS gives none though it can ask for a face, there is nothing to compare, and the PIN alone would
    /// never settle it: as before.
    public func verdict(_ state: Data?) -> Verdict {
        guard let kept = store.load() else { return .first }
        if kept == Self.nobody { return .changed }
        guard let state else { return .known }
        return kept == state ? .known : .changed
    }

    /// The PIN was accepted, or set: the faces and fingers of this moment are the owner's.
    ///
    /// Without one (none on the phone, or iOS cannot ask now) and with nothing kept, nobody is known: the first face added later is
    /// no more the owner's than a second one.
    public func trust(_ state: Data?) {
        if let state { store.save(state) } else if store.load() == nil { distrust() }
    }

    /// The app is open, or was just opened by a face: they become the known ones if none were. A change is only ever accepted by
    /// the PIN.
    public func learn(_ state: Data?) {
        if verdict(state) == .first { trust(state) }
    }

    /// The server refused the PIN that was accepted on the phone.
    public func distrust() { store.save(Self.nobody) }

    /// The sign-out, and the PIN's removal.
    public func forget() { store.save(nil) }
}
