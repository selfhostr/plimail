import PlimailKit
import SwiftUI

private struct AccountSection: Identifiable {
    let account: MailAccount
    let mailboxes: [Mailbox]
    var id: String { account.id }
}

/// Every account and its mailboxes, read only.
struct MailboxesView: View {
    @Environment(AppModel.self) private var model
    let user: User
    @State private var sections: [AccountSection] = []
    @State private var failed = false
    @State private var loaded = false

    var body: some View {
        NavigationStack {
            List {
                ForEach(sections) { section in
                    Section(section.account.name) {
                        ForEach(section.mailboxes) { mailbox in
                            NavigationLink(value: mailbox) {
                                Label {
                                    Text(mailbox.title)
                                } icon: {
                                    Image(systemName: mailbox.symbol)
                                        .foregroundStyle(Color(hex: section.account.color) ?? .accentColor)
                                }
                            }
                            .badge(mailbox.unreadCount ?? 0)
                            .accessibilityIdentifier("mailbox-\(section.account.name)-\(mailbox.path)")
                        }
                    }
                }
            }
            .overlay {
                if failed && sections.isEmpty {
                    ContentUnavailableView {
                        Label("Impossible de charger les boîtes", systemImage: "wifi.exclamationmark")
                    } actions: {
                        Button("Réessayer") { Task { await load() } }
                    }
                } else if !loaded {
                    ProgressView()
                }
            }
            .navigationTitle("Boîtes")
            .navigationDestination(for: Mailbox.self) { mailbox in
                MessagesView(mailbox: mailbox)
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Text(user.name)
                        Button("Se déconnecter", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                            Task { await model.signOut() }
                        }
                    } label: {
                        Image(systemName: "person.crop.circle")
                    }
                    .accessibilityLabel("Compte")
                }
            }
            .refreshable { await load() }
            .task { await load() }
        }
    }

    private func load() async {
        guard let client = model.client else { return }
        do {
            let accounts = try await client.accounts()
            var loadedSections: [AccountSection] = []
            for account in accounts {
                let mailboxes = try await client.mailboxes(accountId: account.id)
                loadedSections.append(AccountSection(account: account, mailboxes: mailboxes.sortedForDisplay()))
            }
            sections = loadedSections
            failed = false
        } catch PlimailError.unauthorized {
            model.sessionEnded()
        } catch {
            failed = true
        }
        loaded = true
    }
}

/// The newest messages of one mailbox, read only.
struct MessagesView: View {
    @Environment(AppModel.self) private var model
    let mailbox: Mailbox
    @State private var messages: [MessageSummary] = []
    @State private var loaded = false
    @State private var failed = false

    var body: some View {
        List(messages) { message in
            MessageRow(message: message)
        }
        .listStyle(.plain)
        .overlay {
            if !loaded {
                ProgressView()
            } else if failed && messages.isEmpty {
                ContentUnavailableView("Impossible de charger les messages", systemImage: "wifi.exclamationmark")
            } else if messages.isEmpty {
                ContentUnavailableView("Aucun message", systemImage: "tray")
            }
        }
        .navigationTitle(mailbox.title)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        guard let client = model.client else { return }
        do {
            messages = try await client.messages(accountId: mailbox.accountId, mailboxPath: mailbox.path)
            failed = false
        } catch PlimailError.unauthorized {
            model.sessionEnded()
        } catch {
            failed = true
        }
        loaded = true
    }
}

struct MessageRow: View {
    let message: MessageSummary

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(message.isRead ? Color.clear : Color.accentColor)
                .frame(width: 9, height: 9)
                .padding(.top, 6)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(message.sender)
                        .font(.headline)
                        .fontWeight(message.isRead ? .regular : .semibold)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    if message.hasAttachments {
                        Image(systemName: "paperclip").foregroundStyle(.secondary).imageScale(.small)
                    }
                    if message.isStarred {
                        Image(systemName: "star.fill").foregroundStyle(.yellow).imageScale(.small)
                    }
                    if let date = message.date {
                        Text(date.listLabel).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                Text(message.subject?.isEmpty == false ? message.subject! : String(localized: "(sans objet)"))
                    .font(.subheadline)
                    .lineLimit(1)
                if let snippet = message.snippet, !snippet.isEmpty {
                    Text(snippet)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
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

    var symbol: String {
        switch role {
        case .inbox: "tray"
        case .sent: "paperplane"
        case .drafts: "doc"
        case .archive: "archivebox"
        case .junk: "xmark.bin"
        case .trash: "trash"
        case .other: "folder"
        }
    }
}

extension [Mailbox] {
    /// The special mailboxes first, in the usual order, then the others by name.
    func sortedForDisplay() -> [Mailbox] {
        let order: [Mailbox.Role] = [.inbox, .drafts, .sent, .archive, .junk, .trash, .other]
        return sorted {
            let (a, b) = (order.firstIndex(of: $0.role) ?? 99, order.firstIndex(of: $1.role) ?? 99)
            return a != b ? a < b : $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }
}

extension Date {
    /// The time for today, the day and month otherwise.
    var listLabel: String {
        Calendar.current.isDateInToday(self)
            ? formatted(date: .omitted, time: .shortened)
            : formatted(.dateTime.day().month(.abbreviated))
    }
}

extension Color {
    /// `#rrggbb`, as accounts store their color.
    init?(hex: String) {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
        self.init(
            red: Double((value >> 16) & 0xFF) / 255,
            green: Double((value >> 8) & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255)
    }
}
