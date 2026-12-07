import Foundation
import Observation
import PlimailKit

/// What the signed-in screens share: the client, the accounts, the composer to open and the toast at the
/// bottom. An action that can be undone (archive, trash, a held send) waits for its toast to go before it
/// reaches the server, so that "Annuler" never has to put mail back.
@MainActor @Observable
final class MailStore {
    struct ComposeRequest: Identifiable {
        let id = UUID()
        var draft: Draft
        var files: [OutgoingMessage.File] = []
    }

    struct Toast: Identifiable {
        let id = UUID()
        var text: String
        var isError = false
        /// Runs when "Annuler" is tapped.
        var undo: (@MainActor () -> Void)?
        /// Runs when the toast goes without "Annuler": the action itself.
        var commit: (@MainActor () async -> Void)?

        var canUndo: Bool { undo != nil }
    }

    /// The UI tests lengthen it with `-toastSeconds`: on a slow simulator a tap can take longer than a toast shows.
    static let toastSeconds = { () -> Double in
        let set = UserDefaults.standard.double(forKey: "toastSeconds")
        return set > 0 ? set : 4
    }()
    /// Longer when the toast offers "Annuler".
    static let undoSeconds = max(6, toastSeconds)

    let client: PlimailClient
    let user: User
    private(set) var accounts: [MailAccount] = []
    var compose: ComposeRequest?
    /// Moves when the composer saved, deleted or sent a message: the lists read their mailbox again.
    private(set) var revision = 0
    private(set) var toast: Toast?
    /// Sample data instead of the server, for the previews.
    let sample: SampleData?

    init(client: PlimailClient, user: User, sample: SampleData? = nil) {
        self.client = client
        self.user = user
        self.sample = sample
        if let sample { accounts = sample.accounts }
    }

    var identities: [SenderIdentity] { SenderIdentity.all(accounts) }

    /// The user's own addresses, left out of a reply to all.
    var ownAddresses: Set<String> { Set(identities.map { $0.email.lowercased() }) }

    func account(_ id: String) -> MailAccount? { accounts.first { $0.id == id } }

    func loadAccounts() async throws {
        guard sample == nil else { return }
        accounts = try await client.accounts()
    }

    /// The account's Junk folder; nil when it has none.
    func junkMailbox(accountId: String) async -> Mailbox? {
        if let sample { return sample.mailboxes[accountId]?.first { $0.role == .junk } }
        let boxes = try? await client.mailboxes(accountId: accountId)
        return boxes?.first { $0.role == .junk }
    }

    func mailChanged() {
        revision += 1
    }

    func write(_ draft: Draft = Draft()) {
        compose = ComposeRequest(draft: draft)
    }

    /// Shows `text`; with `commit`, runs it once the toast has gone unless "Annuler" was tapped first. A new
    /// toast commits the one it replaces at once.
    func show(
        _ text: String, isError: Bool = false, undo: (@MainActor () -> Void)? = nil,
        commit: (@MainActor () async -> Void)? = nil
    ) {
        if let previous = toast, let pending = previous.commit {
            Task { await pending() }
        }
        let next = Toast(text: text, isError: isError, undo: undo, commit: commit)
        toast = next
        let seconds = undo == nil ? Self.toastSeconds : Self.undoSeconds
        Task {
            try? await Task.sleep(for: .seconds(seconds))
            guard toast?.id == next.id else { return }
            toast = nil
            await next.commit?()
        }
    }

    func undoToast() {
        guard let current = toast else { return }
        toast = nil
        current.undo?()
    }
}
