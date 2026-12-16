import Foundation
import Testing

@testable import PlimailKit

@Suite struct SavedMailViewTests {
    /// A defaults domain of its own, empty, for one test.
    private func defaults() -> UserDefaults {
        let name = "SavedMailViewTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test func nothingKeptAtFirstLaunch() {
        #expect(SavedMailView.load(from: defaults()) == nil)
    }

    @Test func eachViewComesBackAsItWasLeft() {
        let defaults = defaults()
        for view in [
            SavedMailView.all, .account("a1"), .mailbox(accountId: "a1", path: "Drafts"), .account("a2"), .all,
        ] {
            view.save(to: defaults)
            #expect(SavedMailView.load(from: defaults) == view)
        }
    }

    /// The UI tests' `-reset`: the view a test left (an account, a folder) is not the next test's start.
    @Test func forgetLeavesNothing() {
        let defaults = defaults()
        SavedMailView.mailbox(accountId: "a1", path: "Drafts").save(to: defaults)
        SavedMailView.forget(in: defaults)
        #expect(SavedMailView.load(from: defaults) == nil)
        for key in [SavedMailView.kindKey, SavedMailView.accountKey, SavedMailView.pathKey] {
            #expect(defaults.object(forKey: key) == nil, "\(key)")
        }
    }

    /// The keys the app wrote before this type: a kept view survives the update.
    @Test func readsWhatEarlierVersionsWrote() {
        let defaults = defaults()
        defaults.set("mailbox", forKey: "startScopeKind")
        defaults.set("a1", forKey: "startScopeAccount")
        defaults.set("INBOX/Factures", forKey: "startScopePath")
        #expect(SavedMailView.load(from: defaults) == .mailbox(accountId: "a1", path: "INBOX/Factures"))
        defaults.set("account", forKey: "startScopeKind")
        #expect(SavedMailView.load(from: defaults) == .account("a1"))
    }

    @Test func anIncompleteViewIsNone() {
        let defaults = defaults()
        defaults.set("mailbox", forKey: "startScopeKind")
        defaults.set("a1", forKey: "startScopeAccount")
        #expect(SavedMailView.load(from: defaults) == nil, "no path")
        defaults.set("account", forKey: "startScopeKind")
        defaults.removeObject(forKey: "startScopeAccount")
        #expect(SavedMailView.load(from: defaults) == nil, "no account")
        defaults.set("label", forKey: "startScopeKind")
        #expect(SavedMailView.load(from: defaults) == nil, "an unknown kind")
    }
}
