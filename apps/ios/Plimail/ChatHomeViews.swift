import PlimailKit
import SwiftUI

// The Messagerie home list under the user's own choices (specs/api/chat.md#mute-and-hide): what is muted, what is hidden,
// the people of the organisation. The logic is in PlimailKit (ChatHome.swift).

/// What the menus of a conversation, a room and the conversation's own screen offer.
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

    /// Where it notifies, then « Masquer » (the bot channel is only muted, as on the web).
    static func sections(_ conversation: ChatConversation, store: MailStore, onHidden: @escaping () -> Void = {}) -> [MenuSection] {
        let id = conversation.id
        let usual = store.chat.knowsUsual == true ? store.chat.usualNotifications : nil
        var result = [
            MenuSection(
                String(localized: "Notifications"),
                ChatNotifications.allCases.map { choice in
                    MenuAction(
                        title: title(choice),
                        // The choice the whole Messagerie has (Réglages › Notifications › Par défaut) says so.
                        subtitle: choice == usual ? String(localized: "Par défaut") : nil,
                        checked: conversation.notificationChoice == choice,
                        identifier: "chatNotify-\(choice.rawValue)"
                    ) {
                        Task { await apply(store) { await store.chat.setSettings(id, notifications: choice) } }
                    }
                })
        ]
        if !conversation.isBotChannel {
            result.append(
                MenuSection([
                    MenuAction(title: String(localized: "Masquer"), symbol: "eye.slash", identifier: "chatHide") {
                        Task {
                            if await apply(store, { await store.chat.setSettings(id, hidden: true) }) { onHidden() }
                        }
                    }
                ]))
        }
        return result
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

/// The bell of the open conversation: where it notifies, and « Masquer ».
struct ChatSettingsMenu: View {
    let conversation: ChatConversation
    let hidden: () -> Void
    @Environment(MailStore.self) private var store

    var body: some View {
        ThemedMenu(sections: { ChatHomeMenu.sections(conversation, store: store, onHidden: hidden) }) {
            Image(systemName: conversation.isMuted ? "bell.slash" : "bell")
                .plimailFont(18).foregroundStyle(Color.ink)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(String(localized: "Notifications"))
        .accessibilityIdentifier("chatSettings")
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
            HStack(spacing: 12) {
                ChatPerson(initial: member.initial, userId: member.id, size: 44, fallbackOnline: member.online)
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
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
            .background(Color.canvas)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // Not `person-…`: « Nouveau message » shows the same people over this list.
        .accessibilityIdentifier("chatPerson-\(member.username)")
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
                        Image(systemName: "speaker.wave.2.fill")
                            .font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.ink)
                            .frame(width: 36, height: 36).background(Color.lineStrong, in: Circle())
                            .accessibilityHidden(true)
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
