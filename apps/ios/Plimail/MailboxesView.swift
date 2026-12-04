import PlimailKit
import SwiftUI

/// docs/design/mobile/Mailboxes.dc.html: every account's mailboxes with their unread count, the folders the
/// user left out of sync under "Dossiers masqués", and a red dot only when the account's sync failed.
struct MailboxesSheet: View {
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Binding var scope: MailScope
    @State private var mailboxes: [String: [Mailbox]] = [:]
    @State private var showingHidden: Set<String> = []

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                ScreenTitle(text: String(localized: "Boîtes"))
                Spacer()
                Button("Terminé") { dismiss() }
                    .font(.system(size: 15))
                    .foregroundStyle(Color.info)
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("doneButton")
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Card {
                        MailboxRow(
                            title: String(localized: "Toutes les boîtes"), symbol: "tray.2", count: allUnread,
                            selected: scope == .all, identifier: "allMailboxes"
                        ) { choose(.all) }
                    }
                    ForEach(store.accounts) { account in
                        accountSection(account)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .presentationBackground(Color.canvas)
        .task { await load() }
    }

    private func accountSection(_ account: MailAccount) -> some View {
        let all = mailboxes[account.id] ?? []
        let shown = all.filter { !$0.isHidden }
        let hidden = all.filter(\.isHidden)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                AccountChip(account: account, size: 24)
                Text(account.email)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Color.ink2)
                    .lineLimit(1)
                Spacer()
                if account.hasError {
                    Circle().fill(Color.warning).frame(width: 8, height: 8)
                        .accessibilityLabel("Erreur de connexion")
                        .accessibilityIdentifier("accountError-\(account.initials)")
                }
            }
            .padding(.horizontal, 4)
            Card {
                ForEach(shown + (showingHidden.contains(account.id) ? hidden : [])) { mailbox in
                    MailboxRow(
                        title: mailbox.title, symbol: nil, count: mailbox.unreadCount, selected: scope == .mailbox(mailbox),
                        identifier: "mailbox-\(account.name)-\(mailbox.path)"
                    ) { choose(.mailbox(mailbox)) }
                }
                if !hidden.isEmpty {
                    Button {
                        if showingHidden.contains(account.id) {
                            showingHidden.remove(account.id)
                        } else {
                            showingHidden.insert(account.id)
                        }
                    } label: {
                        HStack {
                            Text(
                                showingHidden.contains(account.id)
                                    ? String(localized: "Masquer les dossiers masqués")
                                    : String(localized: "Dossiers masqués (\(hidden.count))"))
                            Spacer()
                        }
                        .font(.system(size: 14))
                        .foregroundStyle(Color.ink2)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("hiddenMailboxes-\(account.initials)")
                }
            }
        }
    }

    private var allUnread: Int? {
        let inboxes = store.accounts.compactMap { mailboxes[$0.id]?.first { $0.role == .inbox }?.unreadCount }
        return inboxes.isEmpty ? nil : inboxes.reduce(0, +)
    }

    private func choose(_ next: MailScope) {
        scope = next
        dismiss()
    }

    private func load() async {
        let store = self.store
        if let sample = store.sample {
            mailboxes = sample.mailboxes
            return
        }
        // Every account at once: one slow server does not hold back the others.
        let client = store.client
        await withTaskGroup(of: (String, [Mailbox]?).self) { group in
            for account in store.accounts {
                group.addTask { (account.id, try? await client.mailboxes(accountId: account.id)) }
            }
            for await (id, list) in group {
                if let list { mailboxes[id] = list.sortedForDisplay() }
            }
        }
    }
}

private struct MailboxRow: View {
    let title: String
    let symbol: String?
    let count: Int?
    let selected: Bool
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                if let symbol { Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(Color.ink2) }
                Text(title).font(.system(size: 16, weight: selected ? .semibold : .regular))
                Spacer()
                if let count, count > 0 {
                    Text("\(count)").font(.system(size: 14)).foregroundStyle(Color.ink2)
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(identifier)
        .overlay(alignment: .bottom) { RowDivider() }
    }
}

#Preview("Boîtes") {
    MailboxesSheet(scope: .constant(.all)).previewEnvironment()
}
