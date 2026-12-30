import PlimailKit
import SwiftUI

// The Messagerie home list under the user's own choices (specs/api/chat.md#mute-and-hide): what is muted, what is hidden,
// the people of the organisation. The logic is in PlimailKit (ChatHome.swift).

/// What the long press on a row of the list offers, and the words of where a conversation notifies.
@MainActor
enum ChatHomeMenu {
    /// « Ordinateur et téléphone », « Ordinateur seulement », « Téléphone seulement », « Aucune », as the web words them.
    static func title(_ choice: ChatNotifications) -> String {
        switch choice {
        case .all: String(localized: "Ordinateur et téléphone")
        case .computer: String(localized: "Ordinateur seulement")
        case .phone: String(localized: "Téléphone seulement")
        case .off: String(localized: "Aucune")
        }
    }

    static func symbol(_ choice: ChatNotifications) -> String {
        switch choice {
        case .all: "bell"
        case .computer: "desktopcomputer"
        case .phone: "iphone"
        case .off: "bell.slash"
        }
    }

    /// « Marquer comme lu » when something is unread, « Marquer comme non lu » when the other side wrote last, where it
    /// notifies, « Gérer » for who may, and « Masquer » (the bot channel is only muted, as on the web). Apart, at the end:
    /// leaving or deleting, which `remove` confirms first.
    static func sections(
        _ conversation: ChatConversation, store: MailStore, notifications: @escaping () -> Void, manage: @escaping () -> Void,
        remove: @escaping (ChatRemoval) -> Void
    ) -> [MenuSection] {
        let id = conversation.id
        var actions: [MenuAction] = []
        if conversation.holdsUnread {
            actions.append(
                MenuAction(title: String(localized: "Marquer comme lu"), symbol: "envelope.open", identifier: "chatMarkRead") {
                    Task { await apply(store) { await store.chat.markAllRead(id) } }
                })
        }
        if ChatConversationActions.mayMarkUnread(conversation, me: store.chat.me) {
            actions.append(
                MenuAction(
                    title: String(localized: "Marquer comme non lu"), symbol: "envelope.badge", identifier: "chatMarkUnread"
                ) {
                    Task { await apply(store) { await store.chat.markUnread(id) } }
                })
        }
        actions.append(
            MenuAction(
                title: String(localized: "Notifications"), symbol: symbol(conversation.notificationChoice),
                identifier: "chatNotifications", action: notifications))
        if store.chat.canManage(conversation) {
            actions.append(
                MenuAction(
                    title: String(localized: "Gérer"), symbol: "person.2", identifier: "chatManage", action: manage))
        }
        if !conversation.isBotChannel {
            actions.append(
                MenuAction(title: String(localized: "Masquer"), symbol: "eye.slash", identifier: "chatHide") {
                    Task { await apply(store) { await store.chat.setSettings(id, hidden: true) } }
                })
        }
        let removals = ChatConversationActions.removals(for: conversation, me: store.chat.me).map { removal in
            MenuAction(
                title: ChatRemovalWords.action(removal), symbol: ChatRemovalWords.symbol(removal), role: .destructive,
                identifier: ChatRemovalWords.identifier(removal)
            ) { remove(removal) }
        }
        return removals.isEmpty ? [MenuSection(actions)] : [MenuSection(actions), MenuSection(removals)]
    }

    /// A voice room only hides (it notifies nobody).
    static func roomSections(_ room: ChatRoom, store: MailStore) -> [MenuSection] {
        let id = room.id
        return [
            MenuSection([
                MenuAction(title: String(localized: "Masquer"), symbol: "eye.slash", identifier: "roomHide-\(room.name)") {
                    Task { await apply(store) { await store.chat.setRoomHidden(id, true) } }
                }
            ])
        ]
    }

    /// Runs a change and says so when the server refused it.
    @discardableResult
    static func apply(_ store: MailStore, _ change: @MainActor () async -> Bool) async -> Bool {
        let done = await change()
        if !done { store.show(String(localized: "L’action a échoué."), isError: true) }
        return done
    }
}

/// The words of leaving or deleting a conversation.
@MainActor
enum ChatRemovalWords {
    static func action(_ removal: ChatRemoval) -> String {
        switch removal {
        case .leaveChannel: String(localized: "Quitter le salon")
        case .deleteChannel: String(localized: "Supprimer le salon")
        case .deleteDirect: String(localized: "Supprimer la discussion")
        }
    }

    static func symbol(_ removal: ChatRemoval) -> String {
        removal == .leaveChannel ? "rectangle.portrait.and.arrow.right" : "trash"
    }

    static func identifier(_ removal: ChatRemoval) -> String {
        switch removal {
        case .leaveChannel: "chatChannelLeave"
        case .deleteChannel: "chatChannelDelete"
        case .deleteDirect: "chatDirectDelete"
        }
    }

    /// The button that confirms.
    static func confirmation(_ removal: ChatRemoval) -> String {
        switch removal {
        case .leaveChannel: "chatChannelLeaveConfirm"
        case .deleteChannel: "chatChannelDeleteConfirm"
        case .deleteDirect: "chatDirectDeleteConfirm"
        }
    }

    static func question(_ removal: ChatRemoval, name: String) -> String {
        switch removal {
        case .leaveChannel: String(localized: "Quitter le salon « \(name) » ?")
        case .deleteChannel: String(localized: "Supprimer le salon « \(name) » ?")
        case .deleteDirect: String(localized: "Supprimer la discussion avec \(name) ?")
        }
    }

    static func consequence(_ removal: ChatRemoval) -> String {
        switch removal {
        case .leaveChannel:
            String(localized: "Vous n'aurez plus accès à ses messages. Quelqu'un du salon devra vous y remettre.")
        case .deleteChannel:
            String(localized: "Le salon et tous ses messages sont supprimés pour tout le monde. Cette action est définitive.")
        case .deleteDirect:
            String(localized: "Elle est supprimée pour vous seulement, définitivement. L'autre personne garde la sienne.")
        }
    }
}

/// A removal asked for and not confirmed yet.
struct PendingChatRemoval: Equatable {
    let removal: ChatRemoval
    let conversationId: String
    let name: String

    init(_ removal: ChatRemoval, _ conversation: ChatConversation) {
        self.removal = removal
        conversationId = conversation.id
        name = conversation.name
    }
}

private struct ChatRemovalConfirmation: ViewModifier {
    @Binding var pending: PendingChatRemoval?
    let done: () -> Void
    @Environment(MailStore.self) private var store

    func body(content: Content) -> some View {
        content.themedConfirmation(
            pending.map { ChatRemovalWords.question($0.removal, name: $0.name) },
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            message: pending.map { ChatRemovalWords.consequence($0.removal) }
        ) {
            guard let asked = pending else { return [] }
            return [
                MenuAction(
                    title: ChatRemovalWords.action(asked.removal), symbol: ChatRemovalWords.symbol(asked.removal),
                    role: .destructive, identifier: ChatRemovalWords.confirmation(asked.removal)
                ) { Task { await run(asked) } }
            ]
        }
    }

    private func run(_ asked: PendingChatRemoval) async {
        do {
            try await store.chat.remove(asked.removal, asked.conversationId)
            done()
            // What other apps may share to no longer lists it.
            await ShareInbox.shared.feed()
        } catch let coded as ChatAPIError {
            store.show(coded.text, isError: true)
        } catch {
            store.show(String(localized: "L’action a échoué."), isError: true)
        }
    }
}

extension View {
    /// Asks before leaving or deleting a conversation, does it, then calls `done`.
    func chatRemovalConfirmation(_ pending: Binding<PendingChatRemoval?>, done: @escaping () -> Void = {}) -> some View {
        modifier(ChatRemovalConfirmation(pending: pending, done: done))
    }
}

/// Where a conversation notifies: four choices, the one in force ticked, then « Masquer ». Under them, leaving or deleting. From the bell of the open
/// conversation and from the long press of the list.
struct ChatNotificationsSheet: View {
    let conversationId: String
    var onHidden: () -> Void = {}
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var removing: PendingChatRemoval?
    /// The height of what is inside, which the sheet takes: it grows with the text size.
    @State private var height: CGFloat = 380
    @ScaledMetric(relativeTo: .body) private var iconWidth: CGFloat = 26

    var body: some View {
        let chat = store.chat
        let conversation = chat.conversation(conversationId)
        let choice = conversation?.notificationChoice
        let usual = chat.knowsUsual == true ? chat.usualNotifications : nil
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Notifications").plimailFont(18, weight: .semibold).foregroundStyle(Color.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text(conversation?.name ?? "").plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1)
                }
                .padding(.horizontal, 4)
                Card {
                    ForEach(ChatNotifications.allCases, id: \.self) { item in
                        if item != ChatNotifications.allCases.first { RowDivider().padding(.leading, 26 + iconWidth) }
                        line(
                            ChatHomeMenu.title(item), symbol: ChatHomeMenu.symbol(item), usual: item == usual,
                            checked: item == choice, identifier: "chatNotify-\(item.rawValue)"
                        ) {
                            Task {
                                await ChatHomeMenu.apply(store) { await chat.setSettings(conversationId, notifications: item) }
                            }
                            dismiss()
                        }
                    }
                }
                if conversation?.isBotChannel == false {
                    Card {
                        line(String(localized: "Masquer"), symbol: "eye.slash", identifier: "chatHide") {
                            Task {
                                let done = await ChatHomeMenu.apply(store) { await chat.setSettings(conversationId, hidden: true) }
                                if done { onHidden() }
                            }
                            dismiss()
                        }
                    }
                }
                if let conversation {
                    let removals = ChatConversationActions.removals(for: conversation, me: chat.me)
                    if !removals.isEmpty {
                        Card {
                            ForEach(removals, id: \.self) { removal in
                                if removal != removals.first { RowDivider().padding(.leading, 26 + iconWidth) }
                                line(
                                    ChatRemovalWords.action(removal), symbol: ChatRemovalWords.symbol(removal),
                                    destructive: true, identifier: ChatRemovalWords.identifier(removal)
                                ) { removing = PendingChatRemoval(removal, conversation) }
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 24)
            .padding(.bottom, 16)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Color.canvas.ignoresSafeArea())
        .presentationBackground(Color.canvas)
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.visible)
        .chatRemovalConfirmation($removing) { dismiss() }
    }

    private func line(
        _ title: String, symbol: String, usual: Bool = false, checked: Bool = false, destructive: Bool = false,
        identifier: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: symbol).plimailFont(18).foregroundStyle(destructive ? Color.warningInk : Color.ink)
                    .frame(width: iconWidth)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).plimailFont(16, weight: checked ? .semibold : .regular)
                        .foregroundStyle(destructive ? Color.warningInk : Color.ink)
                        .multilineTextAlignment(.leading)
                    if usual { Text("Par défaut").plimailFont(13).foregroundStyle(Color.ink2) }
                }
                .padding(.vertical, 8)
                Spacer(minLength: 8)
                if checked { Image(systemName: "checkmark").plimailFont(15, weight: .semibold).foregroundStyle(Color.ink) }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(checked ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(identifier)
    }
}

/// A bell crossed out after the name of a muted conversation.
struct MutedMark: View {
    var body: some View {
        Image(systemName: "bell.slash")
            .font(.system(size: 12))
            .foregroundStyle(Color.ink3)
            .accessibilityLabel(String(localized: "Notifications coupées"))
            .accessibilityIdentifier("chatMutedMark")
    }
}

/// The dot of a muted or hidden conversation that holds something new, or of a channel not opened yet.
struct NewDot: View {
    /// What the screen reader says.
    var label = String(localized: "Nouveaux messages")

    var body: some View {
        Circle().fill(Color.info).frame(width: 9, height: 9)
            .accessibilityLabel(label)
    }
}

/// The mark after the name of someone outside the organisation.
struct ExternalTag: View {
    var body: some View {
        Text("Externe")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(Color.surface2, in: Capsule())
            .fixedSize()
    }
}

/// A member the user has no direct message with yet: a tap opens it (it is created then, as « Nouveau message » does).
struct ChatPersonRow: View {
    let member: ChatMember
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: ChatRowMetrics.gap) {
                ChatPerson(initial: member.initial, userId: member.id, size: ChatRowMetrics.disc, fallbackOnline: member.online)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text(member.name).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1)
                        if member.isExternal { ExternalTag() }
                    }
                    if let job = member.jobTitle, !job.isEmpty {
                        Text(job).plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1)
                    } else if member.name != member.username {
                        Text(member.username).plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1)
                    }
                }
                .padding(.vertical, 6)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, ChatRowMetrics.inset)
            .frame(maxWidth: .infinity, minHeight: ChatRowMetrics.height, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // Not `person-…`: « Nouveau message » shows the same people over this list.
        .accessibilityIdentifier("chatPerson-\(member.username)")
    }
}

/// The profile of somebody else, from the photo at the top of the conversation: who they are and what they show.
struct ChatPersonSheet: View {
    let person: ChatMember
    @Environment(MailStore.self) private var store
    @State private var height: CGFloat = 300

    var body: some View {
        let status = store.chat.status(of: person.id, fallbackOnline: person.online)
        ScrollView {
            VStack(spacing: 6) {
                ChatPerson(initial: person.initial, userId: person.id, size: 96, showsStatus: false)
                    .padding(.top, 28)
                    .padding(.bottom, 8)
                HStack(spacing: 8) {
                    Text(person.name).plimailFont(22, weight: .semibold).foregroundStyle(Color.ink)
                        .multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("personSheetName")
                    if person.isExternal { ExternalTag() }
                }
                HStack(spacing: 6) {
                    if status == .offline {
                        Circle().stroke(Color.ink3, lineWidth: 1.5).frame(width: 10, height: 10)
                    } else {
                        PresenceDot(status: status, size: 10)
                    }
                    Text(PresenceDot.title(status)).plimailFont(15).foregroundStyle(Color.ink2)
                }
                .accessibilityElement(children: .combine)
                if let job = person.jobTitle, !job.isEmpty {
                    Text(job).plimailFont(15).foregroundStyle(Color.inkBody).multilineTextAlignment(.center)
                }
                if person.name != person.username {
                    Text(person.username).plimailFont(14).foregroundStyle(Color.ink2)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Color.canvas.ignoresSafeArea())
        .presentationBackground(Color.canvas)
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.visible)
    }
}

/// « Salons masqués (n) » at the foot of the list: folded, then each with « Afficher ».
struct ChatHiddenSection: View {
    let conversations: [ChatConversation]
    let rooms: [ChatRoom]
    let open: (String) -> Void
    @Environment(MailStore.self) private var store
    @State private var expanded = false

    var body: some View {
        VStack(spacing: 0) {
            Button { expanded.toggle() } label: {
                HStack {
                    Text("Salons masqués (\(conversations.count + rooms.count))")
                        .plimailFont(13, weight: .medium).foregroundStyle(Color.ink2)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.system(size: 11, weight: .semibold)).foregroundStyle(Color.ink3)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 8)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chatHiddenToggle")
            .accessibilityAddTraits(.isHeader)
            if expanded {
                ForEach(conversations) { conversation in
                    line(
                        title: conversation.name, muted: conversation.isMuted, news: conversation.hasNewWhileQuiet,
                        open: { open(conversation.id) },
                        show: { await store.chat.setSettings(conversation.id, hidden: false) }
                    ) { ChatAvatar(conversation: conversation, size: 36) }
                }
                ForEach(rooms) { room in
                    line(
                        title: room.name, muted: false, news: false, open: nil,
                        show: { await store.chat.setRoomHidden(room.id, false) }
                    ) {
                        ChannelDisc(id: room.id, size: 36) {
                            Image(systemName: "speaker.wave.2.fill").font(.system(size: 14, weight: .semibold))
                        }
                    }
                }
            }
        }
    }

    private func line<Mark: View>(
        title: String, muted: Bool, news: Bool, open: (() -> Void)?, show: @escaping @MainActor () async -> Bool,
        @ViewBuilder mark: () -> Mark
    ) -> some View {
        HStack(spacing: 12) {
            Button { open?() } label: {
                HStack(spacing: 12) {
                    mark()
                    Text(title).plimailFont(15).foregroundStyle(Color.ink2).lineLimit(1)
                    if muted { MutedMark() }
                    if news { NewDot() }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(open == nil)
            Button(String(localized: "Afficher")) {
                Task { await ChatHomeMenu.apply(store, show) }
            }
            .plimailFont(14)
            .foregroundStyle(Color.info)
            .frame(minHeight: 44)
            .accessibilityLabel(String(localized: "Afficher \(title)"))
            .accessibilityIdentifier("chatShow-\(title)")
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 48)
    }
}
