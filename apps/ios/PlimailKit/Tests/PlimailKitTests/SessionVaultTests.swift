import Foundation
import PlimailShare
import Testing

@testable import PlimailKit

/// The Keychain, with a list of what goes wrong. Every operation has a number: `dies` stops the app there (nothing happens
/// from then on), `fails` makes one fail.
private final class FakeKeychain: @unchecked Sendable {
    enum Slot { case own, shared }
    struct Item: KeychainSlot {
        let chain: FakeKeychain
        let slot: Slot
        func read() -> KeychainRead { chain.read(slot) }
        func write(_ data: Data) -> Bool { chain.write(slot, data) }
        func delete() -> Bool { chain.delete(slot) }
    }
    var items: [Slot: Data] = [:]
    var step = 0
    var dies = Int.max
    var fails: Set<Int> = []
    /// Writes to the group that say they worked and kept something else.
    var corrupts = false
    /// Not unlocked since the phone started: what is there cannot be read, what is not is known not to be.
    var locked = false
    var sessionsSeen: [Bool] = []

    private func begin() -> Bool {
        step += 1
        return step < dies && !fails.contains(step)
    }
    private func read(_ slot: Slot) -> KeychainRead {
        guard begin() else { return .unreadable }
        guard let data = items[slot] else { return .missing }
        return locked ? .locked : .found(data)
    }
    private func write(_ slot: Slot, _ data: Data) -> Bool {
        guard begin(), !locked else { return false }
        items[slot] = corrupts && slot == .shared ? Data("?".utf8) : data
        sessionsSeen.append(!items.isEmpty)
        return true
    }
    private func delete(_ slot: Slot) -> Bool {
        guard begin() else { return false }
        items[slot] = nil
        sessionsSeen.append(!items.isEmpty)
        return true
    }
    /// The next launch: nothing fails any more.
    func restart() {
        step = 0
        dies = .max
        fails = []
        corrupts = false
    }
    func vault(shared: Bool = true, server: String? = "https://mail.example.org") -> SessionVault {
        SessionVault(
            own: Item(chain: self, slot: .own), shared: shared ? Item(chain: self, slot: .shared) : nil,
            server: { server.flatMap(URL.init(string:)) })
    }
    /// What the extension reads.
    var token: String? { items[.shared].flatMap { try? JSONDecoder().decode(SharedSessionItem.self, from: $0) }?.token }
}

@Suite struct SessionVaultTests {
    private let old = Credential.deviceToken("OLD", origin: .pairing)
    private let new = Credential.deviceToken("NEW", origin: .pairing)

    /// A phone of the version before: the app's own item only.
    private func before(_ credential: Credential? = nil) throws -> FakeKeychain {
        let chain = FakeKeychain()
        chain.items[.own] = try JSONEncoder().encode(credential ?? old)
        return chain
    }

    @Test func theMove() throws {
        let chain = try before()
        #expect(chain.vault().migrate() == .moved)
        #expect(chain.items[.own] == nil && chain.token == "OLD")
        #expect(chain.vault().load() == old)
        #expect(chain.vault().migrate() == .nothingToMove)
    }

    @Test func everyFailureAndEveryInterruptionKeepsTheSession() throws {
        let steps = 6
        for step in 1...steps {
            for dies in [true, false] {
                let chain = try before()
                if dies { chain.dies = step } else { chain.fails = [step] }
                let result = chain.vault().migrate()
                if step < steps { #expect(result != .moved, "\(step)") }
                chain.restart()
                #expect(chain.vault().load() == old, "after \(step), dies: \(dies)")
                chain.vault().migrate()
                #expect(chain.vault().load() == old && chain.items[.own] == nil && chain.token == "OLD")
            }
        }
    }

    @Test func aCopyThatIsNotTheSameIsNotTrusted() throws {
        let chain = try before()
        chain.corrupts = true
        #expect(chain.vault().migrate() == .kept)
        #expect(chain.vault().load() == old)
    }

    @Test func aRenewedTokenAtEveryFailure() throws {
        // From each place the session can be: moved, not moved, and in both.
        for start in 0..<3 {
            for step in 1...8 {
                for dies in [true, false] {
                    let chain = try before()
                    if start > 0 { chain.vault().migrate() }
                    if start == 2 { chain.items[.own] = try JSONEncoder().encode(old) }
                    chain.restart()
                    chain.sessionsSeen = []
                    if dies { chain.dies = step } else { chain.fails = [step] }
                    chain.vault().save(new)
                    #expect(chain.sessionsSeen.allSatisfy { $0 }, "a moment without a session")
                    chain.restart()
                    let kept = chain.vault().load()
                    #expect(kept == new || kept == old, "from \(start), at \(step), dies: \(dies)")
                    chain.vault().save(new)
                    #expect(chain.vault().load() == new && chain.token == "NEW" && chain.items[.own] == nil)
                }
            }
        }
    }

    @Test func aStaleOwnItemNeverComesBack() throws {
        let chain = try before()
        // Copied, but the old item could not be removed; then the token is renewed, and its removal fails again.
        chain.fails = [5]
        chain.vault().migrate()
        #expect(chain.items[.own] != nil && chain.token == "OLD")
        chain.restart()
        chain.fails = [5]
        chain.vault().save(new)
        chain.restart()
        #expect(chain.vault().load() == new)
        chain.vault().migrate()
        #expect(chain.vault().load() == new && chain.token == "NEW")
    }

    @Test func withoutTheGroupNothingChanges() throws {
        let chain = try before()
        let vault = chain.vault(shared: false)
        #expect(vault.migrate() == .kept && vault.load() == old)
        vault.save(new)
        #expect(vault.load() == new && chain.items[.shared] == nil)
        vault.save(nil)
        #expect(vault.load() == nil)
    }

    @Test func aCookieAndAnUnknownServerStayTheApps() throws {
        let cookie = Credential.sessionCookie("c")
        let chain = try before(cookie)
        #expect(chain.vault().migrate() == .kept && chain.vault().load() == cookie && chain.items[.shared] == nil)
        chain.vault().save(new)
        chain.vault().save(cookie)
        #expect(chain.vault().load() == cookie && chain.items[.shared] == nil)
        let other = try before()
        #expect(other.vault(server: nil).migrate() == .kept && other.vault(server: nil).load() == old)
    }

    @Test func anOlderVersionThenThisOneAgain() throws {
        let chain = try before()
        chain.vault().migrate()
        // The older version does not see the group: signed out, then signed in again with its own item.
        #expect(chain.vault(shared: false).load() == nil)
        chain.vault(shared: false).save(new)
        #expect(chain.vault().load() == new)
        #expect(chain.vault().migrate() == .moved && chain.token == "NEW")
        // Signed in to another server there, and out: the token of the first is not used for it.
        #expect(chain.vault(server: "https://other.example.org").load() == nil)
    }

    @Test func beforeTheFirstUnlockNobodyIsSignedOut() throws {
        for moved in [false, true] {
            let chain = try before()
            if moved { chain.vault().migrate() }
            chain.locked = true
            #expect(chain.vault().isLocked && chain.vault().load() == nil)
            #expect(chain.vault().migrate() != .moved)
            chain.locked = false
            #expect(!chain.vault().isLocked && chain.vault().load() == old)
        }
        let empty = FakeKeychain()
        empty.locked = true
        #expect(!empty.vault().isLocked)
    }

    @Test func signingOutErasesBoth() throws {
        let chain = try before()
        chain.vault().migrate()
        chain.items[.own] = try JSONEncoder().encode(old)
        chain.vault().save(nil)
        #expect(chain.items.isEmpty && chain.vault().load() == nil)
    }
}
