import PlimailKit
import SwiftUI

// Réglages › Notifications, the computer and the phone apart (specs/api/accounts.md#accountsupdate, chat.md#mute-and-hide),
// worded as the web's table « Par source ». The choices are in PlimailKit (NotificationPlaces.swift).

/// The two switches of a source: the computer's and this phone's (every native app counts as the phone).
struct PlaceSwitches: View {
    let name: String
    let choice: ChatNotifications
    let identifier: String
    let change: (_ phone: Bool?, _ computer: Bool?) -> Void

    var body: some View {
        HStack(spacing: 20) {
            Toggle(String(localized: "Ordinateur"), isOn: Binding(get: { choice.computer }, set: { change(nil, $0) }))
                .accessibilityLabel(String(localized: "Notifications de \(name) : ordinateur"))
                .accessibilityIdentifier("\(identifier)-computer")
            Toggle(String(localized: "Téléphone"), isOn: Binding(get: { choice.phone }, set: { change($0, nil) }))
                .accessibilityLabel(String(localized: "Notifications de \(name) : téléphone"))
                .accessibilityIdentifier("\(identifier)-phone")
        }
        .plimailFont(15)
        .foregroundStyle(Color.ink)
        .tint(Color.info)
    }
}

/// « Messagerie »: the default of the whole chat, then the conversations that differ from it; the button shows the others.
struct ChatPlacesSection: View {
    @Environment(MailStore.self) private var store
    @State private var showAll = false
    /// The conversations changed here stay in sight whatever they become: a line that leaves under the finger cannot be put
    /// back.
    @State private var touched: Set<String> = []
    @State private var failed = false

    var body: some View {
        let chat = store.chat
        let usual = chat.usualNotifications
        let list = chat.conversations.filter { !$0.isHidden }
        let shown = showAll ? list : ChatNotificationSources.exceptions(list, usual: usual, touched: touched)
        VStack(alignment: .leading, spacing: 8) {
            Text("Messagerie")
                .plimailFont(13, weight: .medium)
                .foregroundStyle(Color.ink2)
                .padding(.horizontal, 4)
                .padding(.top, 4)
                .accessibilityAddTraits(.isHeader)
            Card {
                line(name: String(localized: "Par défaut"), choice: usual, identifier: "chatDefaultNotifications") { phone, computer in
                    Task { failed = !(await store.chat.setUsualPlace(phone: phone, computer: computer)) }
                }
                ForEach(shown) { conversation in
                    line(
                        name: conversation.kind == .team ? "# \(conversation.name)" : conversation.name,
                        choice: conversation.notificationChoice, identifier: "chatNotifications-\(conversation.id)"
                    ) { phone, computer in
                        touched.insert(conversation.id)
                        Task { failed = !(await store.chat.setPlace(conversation.id, phone: phone, computer: computer)) }
                    }
                }
                if showAll || list.count > shown.count {
                    Button {
                        showAll.toggle()
                    } label: {
                        HStack {
                            Text(showAll ? String(localized: "Seulement celles qui diffèrent") : String(localized: "Toutes les conversations (\(list.count))"))
                                .plimailFont(15).foregroundStyle(Color.info)
                            Spacer()
                        }
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chatNotificationsAll")
                }
            }
            Footnote(
                text: String(
                    localized: "Une conversation sans réglage à elle suit « Par défaut » et change avec lui. Choisir le réglage par défaut dans une conversation la remet à sa suite."))
            if failed { ErrorText(message: String(localized: "L’action a échoué.")) }
        }
    }

    private func line(
        name: String, choice: ChatNotifications, identifier: String, change: @escaping (Bool?, Bool?) -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(name).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1)
            PlaceSwitches(name: name, choice: choice, identifier: identifier, change: change)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .overlay(alignment: .bottom) { RowDivider() }
    }
}
