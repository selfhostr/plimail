import PlimailKit
import SwiftUI

/// What the mail list shows: every account's inbox, one account's inbox, or one mailbox.
enum MailScope: Hashable {
    case all
    case account(String)
    case mailbox(Mailbox)
}

/// docs/design/mobile/Inbox.dc.html, read only: the account chips, the search over the loaded list, and the
/// messages split into "Aujourd'hui" and "Plus anciens". Writing and the tab bar come with their screens.
struct InboxView: View {
    @Environment(AppModel.self) private var model
    @State private var scope = MailScope.all
    @State private var accounts: [MailAccount] = []
    @State private var messages: [MessageSummary] = []
    @State private var query = ""
    @State private var loaded = false
    @State private var failed = false
    @State private var showingMailboxes = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    list
                }
            }
            .refreshable { await load() }
            .overlay { placeholder }
        }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .task(id: scope) { await load() }
        .sheet(isPresented: $showingMailboxes) {
            MailboxesSheet(accounts: accounts, scope: $scope)
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Button { showingMailboxes = true } label: {
                    Image(systemName: "line.3.horizontal").font(.system(size: 20))
                        .frame(width: 44, height: 44)
                }
                .foregroundStyle(Color.ink)
                .padding(.leading, -10)
                .accessibilityLabel("Boîtes et dossiers")
                .accessibilityIdentifier("mailboxesButton")
                Spacer()
                Button { Task { await load() } } label: {
                    Image(systemName: "arrow.triangle.2.circlepath").font(.system(size: 18))
                        .frame(width: 44, height: 44)
                }
                .foregroundStyle(Color.ink2)
                .padding(.trailing, -10)
                .accessibilityLabel("Synchroniser")
            }
            Text(title)
                .font(.system(size: 30, weight: .semibold))
                .kerning(-0.3)
                .accessibilityIdentifier("listTitle")
            chips
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 14, weight: .semibold))
                TextField("", text: $query, prompt: Text("Rechercher").foregroundStyle(Color.ink2))
                    .font(.system(size: 15))
                    .foregroundStyle(Color.ink)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("searchField")
            }
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 12)
            .frame(height: 40)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                Button { scope = .all } label: {
                    Text("Toutes")
                        .font(.system(size: 13, weight: .semibold))
                        .padding(.horizontal, 12)
                        .frame(height: 32)
                        .foregroundStyle(scope == .all ? Color.onPrimary : Color.ink)
                        .background(scope == .all ? Color.primaryFill : Color.surface2, in: Capsule())
                }
                .accessibilityIdentifier("chip-all")
                ForEach(accounts) { account in
                    Button { scope = .account(account.id) } label: {
                        AccountChip(account: account, size: 32)
                            .padding(3)
                            .overlay {
                                if scope == .account(account.id) { Circle().stroke(Color.ink, lineWidth: 2) }
                            }
                    }
                    .padding(-3)
                    .accessibilityLabel(account.name)
                    .accessibilityIdentifier("chip-\(account.initials)")
                }
            }
            .padding(.vertical, 3)
        }
    }

    @ViewBuilder private var list: some View {
        let shown = filtered
        let today = shown.filter { $0.date.map(Calendar.current.isDateInToday) ?? false }
        let older = shown.filter { !($0.date.map(Calendar.current.isDateInToday) ?? false) }
        if !today.isEmpty {
            SectionLabel(text: "Aujourd'hui", top: 10)
            ForEach(Array(today.enumerated()), id: \.element.id) { index, message in
                MessageRow(message: message, index: index, showsPreview: true)
            }
        }
        if !older.isEmpty {
            SectionLabel(text: "Plus anciens", top: 14)
            ForEach(Array(older.enumerated()), id: \.element.id) { index, message in
                MessageRow(message: message, index: index, showsPreview: false)
            }
        }
    }

    @ViewBuilder private var placeholder: some View {
        if !loaded {
            ProgressView().tint(Color.ink2)
        } else if filtered.isEmpty {
            Text(failed ? "Impossible de charger les messages." : query.isEmpty ? "Aucun message." : "Aucun résultat.")
                .font(.system(size: 15))
                .foregroundStyle(Color.ink2)
        }
    }

    private var title: String {
        switch scope {
        case .all: String(localized: "Toutes les boîtes")
        case .account(let id): accounts.first { $0.id == id }?.name ?? ""
        case .mailbox(let mailbox): mailbox.title
        }
    }

    private var filtered: [MessageSummary] {
        let words = query.split(separator: " ").map(String.init)
        guard !words.isEmpty else { return messages }
        return messages.filter { message in
            let text = [message.sender, message.fromEmail ?? "", message.subject ?? "", message.snippet ?? ""]
                .joined(separator: " ")
            return words.allSatisfy { text.localizedStandardContains($0) }
        }
    }

    private func load() async {
        guard let client = model.client else { return }
        do {
            accounts = try await client.accounts()
            let sources: [(String, String)] =
                switch scope {
                case .all: accounts.map { ($0.id, "INBOX") }
                case .account(let id): [(id, "INBOX")]
                case .mailbox(let mailbox): [(mailbox.accountId, mailbox.path)]
                }
            let lists = try await withThrowingTaskGroup(of: [MessageSummary].self) { group in
                for (account, path) in sources {
                    group.addTask { try await client.messages(accountId: account, mailboxPath: path) }
                }
                var all: [MessageSummary] = []
                for try await list in group { all += list }
                return all
            }
            messages = lists.sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
            failed = false
        } catch PlimailError.unauthorized {
            model.sessionEnded()
        } catch is CancellationError {
            return
        } catch {
            failed = true
        }
        loaded = true
    }
}

private struct SectionLabel: View {
    let text: LocalizedStringKey
    let top: CGFloat

    var body: some View {
        Text(text)
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 16)
            .padding(.top, top)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

struct AccountChip: View {
    let account: MailAccount
    let size: CGFloat

    var body: some View {
        Text(account.initials)
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(Color.onAccent)
            .frame(width: size, height: size)
            .background(Color(accountHex: account.color) ?? Color.info, in: Circle())
    }
}

struct MessageRow: View {
    let message: MessageSummary
    let index: Int
    let showsPreview: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Text(message.senderInitial)
                .font(.system(size: 15, weight: .semibold))
                .frame(width: 40, height: 40)
                .background(index.isMultiple(of: 2) ? Color.selected : Color.lineStrong, in: Circle())
                .overlay(alignment: .leading) {
                    if !message.isRead {
                        Circle().fill(Color.info).frame(width: 8, height: 8).offset(x: -6)
                            .accessibilityLabel("Non lu")
                    }
                }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(message.sender)
                        .font(.system(size: 15, weight: weight))
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if message.hasAttachments {
                        Image(systemName: "paperclip").font(.system(size: 12)).foregroundStyle(Color.ink2)
                            .accessibilityLabel("Pièce jointe")
                    }
                    if let date = message.date {
                        Text(date.listLabel).font(.system(size: 13)).foregroundStyle(Color.ink2)
                    }
                }
                Text(message.subject?.isEmpty == false ? message.subject! : String(localized: "(sans objet)"))
                    .font(.system(size: 14, weight: weight))
                    .foregroundStyle(Color.inkBody)
                    .lineLimit(1)
                if showsPreview, let snippet = message.snippet, !snippet.isEmpty {
                    Text(snippet)
                        .font(.system(size: 13))
                        .foregroundStyle(Color.ink2)
                        .lineLimit(1)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .overlay(alignment: .bottom) { Rectangle().fill(Color.line).frame(height: 1) }
    }

    private var weight: Font.Weight { message.isRead ? .regular : .semibold }
}

/// docs/design/mobile/Mailboxes.dc.html: every account's mailboxes, a red dot when its sync failed.
struct MailboxesSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let accounts: [MailAccount]
    @Binding var scope: MailScope
    @State private var mailboxes: [String: [Mailbox]] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Boîtes").font(.system(size: 30, weight: .semibold))
                Spacer()
                Button("Terminé") { dismiss() }
                    .font(.system(size: 15))
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("doneButton")
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Card {
                        Row(
                            title: String(localized: "Toutes les boîtes"), symbol: "tray.2", count: allUnread,
                            identifier: "allMailboxes"
                        ) { choose(.all) }
                    }
                    ForEach(accounts) { account in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 10) {
                                AccountChip(account: account, size: 24)
                                Text(account.email)
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(Color.ink2)
                                Spacer()
                                if account.hasError {
                                    Circle().fill(Color.warning).frame(width: 8, height: 8)
                                        .accessibilityLabel("Erreur de connexion")
                                        .accessibilityIdentifier("accountError-\(account.initials)")
                                }
                            }
                            .padding(.horizontal, 4)
                            Card {
                                ForEach(mailboxes[account.id] ?? []) { mailbox in
                                    Row(
                                        title: mailbox.title, symbol: nil, count: mailbox.unreadCount,
                                        identifier: "mailbox-\(account.name)-\(mailbox.path)"
                                    ) { choose(.mailbox(mailbox)) }
                                }
                            }
                        }
                    }
                    Card {
                        Button {
                            dismiss()
                            Task { await model.signOut() }
                        } label: {
                            Text("Se déconnecter")
                                .font(.system(size: 16))
                                .foregroundStyle(Color.warningInk)
                                .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                                .padding(.horizontal, 14)
                        }
                        .accessibilityIdentifier("signOutButton")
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

    private var allUnread: Int? {
        let inboxes = accounts.compactMap { mailboxes[$0.id]?.first { $0.role == .inbox }?.unreadCount }
        return inboxes.isEmpty ? nil : inboxes.reduce(0, +)
    }

    private func choose(_ next: MailScope) {
        scope = next
        dismiss()
    }

    private func load() async {
        guard let client = model.client else { return }
        for account in accounts {
            if let list = try? await client.mailboxes(accountId: account.id) {
                mailboxes[account.id] = list.sortedForDisplay()
            }
        }
    }
}

private struct Card<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.line, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 14))
    }
}

private struct Row: View {
    let title: String
    let symbol: String?
    let count: Int?
    let identifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                if let symbol { Image(systemName: symbol).font(.system(size: 18)) }
                Text(title).font(.system(size: 16))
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
        .accessibilityIdentifier(identifier)
        .overlay(alignment: .bottom) { Rectangle().fill(Color.line).frame(height: 1) }
    }
}

extension Mailbox {
    var title: String {
        switch role {
        case .inbox: String(localized: "Boîte de réception")
        case .sent: String(localized: "Envoyés")
        case .drafts: String(localized: "Brouillons")
        case .archive: String(localized: "Archives")
        case .junk: String(localized: "Indésirables")
        case .trash: String(localized: "Corbeille")
        case .other: name
        }
    }
}

extension [Mailbox] {
    /// The special mailboxes first, in the order of the mockup, then the others by name.
    func sortedForDisplay() -> [Mailbox] {
        let order: [Mailbox.Role] = [.inbox, .drafts, .sent, .archive, .junk, .trash, .other]
        return sorted {
            let (a, b) = (order.firstIndex(of: $0.role) ?? 99, order.firstIndex(of: $1.role) ?? 99)
            return a != b ? a < b : $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }
}

extension Date {
    /// "10:42" today, "Hier", the weekday within the week ("lun."), then the day and month.
    var listLabel: String {
        let calendar = Calendar.current
        if calendar.isDateInToday(self) { return formatted(date: .omitted, time: .shortened) }
        if calendar.isDateInYesterday(self) { return String(localized: "Hier") }
        if let days = calendar.dateComponents([.day], from: self, to: .now).day, days < 7 {
            return formatted(.dateTime.weekday(.abbreviated)).capitalized
        }
        return formatted(.dateTime.day().month(.abbreviated))
    }
}
