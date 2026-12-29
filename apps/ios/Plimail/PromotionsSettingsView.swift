import PlimailKit
import SwiftUI

/// Réglages › Promotions: per account, whether advertising is filed in a folder of the mail server
/// (specs/api/promotions.md). No trial mode on the phone.
struct PromotionsSettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    /// The account whose change is on its way.
    @State private var working: String?
    /// What could not be done, under its account.
    @State private var failures: [String: String] = [:]
    @State private var recent: Question?
    @State private var putBack: Question?

    private struct Question: Equatable {
        let accountId: String
        let count: Int
    }

    var body: some View {
        SettingsPage(title: String(localized: "Promotions")) {
            Footnote(text: String(localized: "La publicité est rangée dans un dossier « Promotions » de votre boîte. Dans le doute, un mail reste dans la Réception."))
            if store.isOffline { Footnote(text: String(localized: "Hors ligne : le réglage attend le réseau.")) }
            ForEach(store.accounts) { account in
                if let state = store.promotions?.account(account.id) { card(account, state) }
            }
        }
        .task { await store.loadPromotions() }
        .themedConfirmation(
            String(localized: "Ranger aussi les \(recent?.count ?? 0) promotions des 30 derniers jours ?"),
            isPresented: Binding(get: { recent != nil }, set: { if !$0 { recent = nil } }),
            cancel: String(localized: "Seulement les nouvelles")
        ) {
            let question = recent
            return [
                MenuAction(title: String(localized: "Les ranger"), identifier: "fileRecent") {
                    if let question { run(question.accountId) { try await store.client.fileRecentPromotions(accountId: question.accountId) } }
                }
            ]
        }
        .themedConfirmation(
            String(localized: "Remettre les \(putBack?.count ?? 0) mails rangés dans la Réception ?"),
            isPresented: Binding(get: { putBack != nil }, set: { if !$0 { putBack = nil } }),
            cancel: String(localized: "Les laisser")
        ) {
            let question = putBack
            return [
                MenuAction(title: String(localized: "Les remettre"), identifier: "putBack") {
                    if let question { run(question.accountId) { try await store.client.putBackPromotions(accountId: question.accountId) } }
                }
            ]
        }
    }

    private func card(_ account: MailAccount, _ state: PromotionsState.Account) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Card {
                if state.available {
                    Toggle(isOn: Binding(get: { state.mode == .on }, set: { set(account.id, on: $0) })) {
                        Text(account.email).plimailFont(15)
                    }
                    .tint(Color.info)
                    .disabled(store.isOffline || working != nil)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 52)
                    .accessibilityIdentifier("promotions-\(account.initials)")
                } else {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(account.email).plimailFont(15)
                        Text(Self.reason(state.reason)).plimailFont(13).foregroundStyle(Color.ink2)
                            .accessibilityIdentifier("promotionsReason-\(account.initials)")
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                }
            }
            if working == account.id { ProgressView().tint(Color.ink2).padding(.horizontal, 4) }
            if state.sortedByProvider {
                Footnote(text: String(localized: "Votre fournisseur de mail les range déjà dans Promotions."))
                    .accessibilityIdentifier("promotionsByProvider-\(account.initials)")
            }
            if state.mode == .on && state.folderMissing {
                Footnote(text: String(localized: "Le dossier a disparu : rien n'est rangé."))
                Button("Recréer le dossier") { set(account.id, on: true) }
                    .plimailFont(15, weight: .medium)
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
                    .disabled(store.isOffline || working != nil)
            }
            if let failure = failures[account.id] {
                Text(failure).plimailFont(13).foregroundStyle(Color.warningInk).padding(.horizontal, 4)
                    .accessibilityIdentifier("promotionsFailure-\(account.initials)")
            }
        }
    }

    private static func reason(_ reason: PromotionsState.Account.Unavailable?) -> String {
        switch reason {
        case .gmail: String(localized: "Gmail a déjà ses propres onglets.")
        case .jmap: String(localized: "Pas encore possible sur ce type de compte.")
        case .readOnly: String(localized: "Ce serveur est en lecture seule.")
        case nil: String(localized: "Pas possible sur ce compte.")
        }
    }

    /// Runs one call for an account, then reads the settings again; the lists follow.
    private func run(_ accountId: String, _ work: @escaping () async throws -> Void) {
        guard store.requireOnline() else { return }
        working = accountId
        failures[accountId] = nil
        Task {
            defer { working = nil }
            do {
                try await work()
            } catch PlimailError.rejected("no_move", _) {
                failures[accountId] = String(localized: "Ce serveur de mail ne permet pas de déplacer les mails sans risque.")
            } catch PlimailError.rejected("unreachable", _) {
                failures[accountId] = String(localized: "Le serveur de mail ne répond pas. Rien n'a changé.")
            } catch {
                if model.failure(error) != nil { failures[accountId] = String(localized: "Le réglage n'a pas pu être changé.") }
            }
            await store.loadPromotions()
            store.mailChanged()
        }
    }

    private func set(_ accountId: String, on: Bool) {
        let filed = store.promotions?.account(accountId)?.filed ?? 0
        let wasOn = store.promotions?.account(accountId)?.mode == .on
        run(accountId) {
            let account = try await store.client.setPromotions(accountId: accountId, on: on)
            if on && !wasOn {
                let count = try await store.client.recentPromotions(accountId: accountId)
                if count > 0 { recent = Question(accountId: accountId, count: count) }
            } else if !on {
                let count = max(account.filed, filed)
                if count > 0 { putBack = Question(accountId: accountId, count: count) }
            }
        }
    }
}
