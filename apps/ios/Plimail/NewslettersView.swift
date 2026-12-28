import PlimailKit
import SwiftUI
import UIKit

/// What becomes of a sender's old mails: kept unless said otherwise.
enum OldMails: CaseIterable {
    case keep, archive, trash

    var title: String {
        switch self {
        case .keep: String(localized: "Les garder")
        case .archive: String(localized: "Les archiver")
        case .trash: String(localized: "Les mettre à la corbeille")
        }
    }
}

/// Who writes mailing-list mail, and the way out (specs/api/mail-read.md#mailnewsletters): to check, subscriptions,
/// unsubscribed. Nothing is asked of a sender before a touch. Offline, the last list read, its actions greyed.
struct NewslettersView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var list: NewsletterList?
    /// The server did not give the list on screen.
    @State private var failed = false
    @State private var asked: NewsletterSender?
    @State private var blocking: NewsletterSender?
    /// « Rouvrir la page » : the page, asked about before it opens.
    @State private var senderPage: URL?
    /// The sender whose request is on its way: its buttons wait.
    @State private var working: String?

    private var offline: Bool { store.isOffline }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                Button { dismiss() } label: {
                    Image(systemName: "chevron.left").plimailFont(20, weight: .medium)
                        .foregroundStyle(Color.ink)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Retour")
                .accessibilityIdentifier("newslettersBack")
                ScreenTitle(text: String(localized: "Newsletters"), identifier: "newslettersTitle", size: 24)
            }
            .padding(.leading, 8)
            content
        }
        .background(Color.canvas.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .navigationTitle("Newsletters")
        .tint(Color.ink)
        .task(id: store.revision) { await load() }
        .sheet(item: $asked) { sender in
            NewsletterQuestion(sender: sender) { old in
                asked = nil
                Task { await leave(sender, old: old) }
            }
        }
        .themedConfirmation(
            String(localized: "Bloquer \(blocking?.name ?? "") ?"),
            isPresented: Binding(get: { blocking != nil }, set: { if !$0 { blocking = nil } }),
            message: String(localized: "Ses prochains mails iront à la corbeille.")
        ) {
            let sender = blocking
            return [
                MenuAction(title: String(localized: "Bloquer"), role: .destructive, identifier: "confirmBlock") {
                    if let sender { Task { await block(sender) } }
                }
            ]
        }
        .themedConfirmation(
            String(localized: "Ouvrir la page de \(senderPage?.host() ?? "") ?"),
            isPresented: Binding(get: { senderPage != nil }, set: { if !$0 { senderPage = nil } }),
            message: String(localized: "Vous terminez le désabonnement chez eux.")
        ) {
            let page = senderPage
            return [
                MenuAction(title: String(localized: "Ouvrir la page"), identifier: "openSenderPage") {
                    if let page { UIApplication.shared.open(page) }
                }
            ]
        }
    }

    @ViewBuilder private var content: some View {
        if let list {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if offline {
                        OfflineBanner(text: "Hors ligne : la liste peut dater.", identifier: "newslettersOffline")
                            .padding(.horizontal, 16)
                    } else if failed {
                        OfflineBanner(
                            text: "Liste non mise à jour : le serveur n'a pas pu la donner. Tirez pour réessayer.",
                            symbol: "exclamationmark.triangle", identifier: "newslettersStale"
                        )
                        .padding(.horizontal, 16)
                    }
                    ForEach(NewsletterSender.Section.allCases, id: \.self) { section in
                        let rows = list.senders.filter { $0.section == section }
                        if !rows.isEmpty {
                            SectionLabel(text: Self.title(section), top: 16)
                            ForEach(rows) { sender in
                                row(sender)
                                RowDivider()
                            }
                        }
                    }
                    if list.senders.isEmpty {
                        VStack(spacing: 4) {
                            EmptyState(text: String(localized: "Aucune newsletter"), symbol: "newspaper")
                            Text("Les expéditeurs qui proposent de se désabonner apparaissent ici.")
                                .plimailFont(14).foregroundStyle(Color.ink2).multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(32)
                    }
                    if list.truncated {
                        Text("Seuls \(list.senders.count) expéditeurs sont montrés.")
                            .plimailFont(13).foregroundStyle(Color.ink2).padding(16)
                    }
                }
                .padding(.bottom, 24)
            }
            .refreshable { await Task { await load() }.value }
        } else {
            Group {
                if failed {
                    EmptyState(
                        text: offline
                            ? String(localized: "La liste a besoin du réseau.") : String(localized: "La liste n'a pas pu être chargée."),
                        symbol: "exclamationmark.triangle"
                    ) { Task { await load() } }
                } else {
                    ProgressView().tint(Color.ink2)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private static func title(_ section: NewsletterSender.Section) -> String {
        switch section {
        case .watch: String(localized: "À regarder")
        case .subscriptions: String(localized: "Abonnements")
        case .left: String(localized: "Désabonnés")
        }
    }

    // MARK: A sender

    private func row(_ sender: NewsletterSender) -> some View {
        let status = status(of: sender)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(sender.name).plimailFont(16, weight: .semibold).foregroundStyle(Color.ink)
                Spacer(minLength: 0)
                if store.accounts.count > 1, let account = store.account(sender.accountId) {
                    Circle().fill(Color(accountHex: account.color) ?? Color.info).frame(width: 10, height: 10)
                        .accessibilityLabel(account.email)
                }
            }
            Text(status.text).plimailFont(14).foregroundStyle(status.warns ? Color.warningInk : Color.ink2)
                .accessibilityIdentifier("status-\(sender.address)")
            if sender.section == .subscriptions {
                Text("\(Self.rate(sender.rate)) · lus : \(Int(sender.read)) sur \(sender.count)")
                    .plimailFont(13).foregroundStyle(Color.ink2)
            }
            // Side by side, or one under the other with a large text.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { actions(of: sender) }
                VStack(alignment: .leading, spacing: 4) { actions(of: sender) }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func actions(of sender: NewsletterSender) -> some View {
        switch sender.section {
        case .subscriptions:
            if sender.method == .none || sender.lastMessageId == nil {
                blockButton(sender)
            } else {
                button(String(localized: "Se désabonner"), "unsubscribe", sender) { asked = sender }
            }
        case .watch:
            if sender.doubtful || sender.writesAgain != nil {
                blockButton(sender)
            } else if sender.lastMessageId != nil {
                if sender.method != .none {
                    button(Self.retryTitle(sender.state), "retry", sender) { Task { await again(sender) } }
                }
                button(String(localized: "C'est fait"), "done", sender) { Task { await finish(sender) } }
            }
        case .left:
            EmptyView()
        }
    }

    private func blockButton(_ sender: NewsletterSender) -> some View {
        button(String(localized: "Bloquer"), "block", sender) { blocking = sender }
    }

    private func button(_ title: String, _ id: String, _ sender: NewsletterSender, action: @escaping () -> Void) -> some View {
        Button {
            if store.requireOnline() { action() }
        } label: {
            Text(title)
                .plimailFont(14, weight: .medium)
                .padding(.horizontal, 14)
                .frame(minHeight: 36)
                .overlay(Capsule().stroke(Color.lineStrong, lineWidth: 1))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(offline || working == sender.id ? Color.ink3 : Color.ink)
        .disabled(offline || working != nil)
        .accessibilityLabel("\(title), \(sender.name)")
        .accessibilityIdentifier("\(id)-\(sender.address)")
    }

    private static func retryTitle(_ state: NewsletterSender.State?) -> String {
        switch state {
        case .mail: String(localized: "Préparer le mail")
        case .page: String(localized: "Rouvrir la page")
        default: String(localized: "Ouvrir la page")
        }
    }

    private static func rate(_ rate: NewsletterSender.Rate) -> String {
        switch rate {
        case .perDay(let n): String(localized: "\(n) par jour")
        case .perWeek(let n): String(localized: "\(n) par semaine")
        case .perMonth(let n): String(localized: "\(n) par mois")
        }
    }

    /// « aujourd'hui », « hier », « il y a 4 jours », by the calendar of this phone.
    private static func when(_ date: Date?) -> String {
        let calendar = Calendar.current
        let days = date.map {
            calendar.dateComponents([.day], from: calendar.startOfDay(for: $0), to: calendar.startOfDay(for: .now)).day ?? 0
        } ?? 0
        return switch days {
        case ...0: String(localized: "aujourd'hui")
        case 1: String(localized: "hier")
        default: String(localized: "il y a \(days) jours")
        }
    }

    private func status(of sender: NewsletterSender) -> (text: String, warns: Bool) {
        if sender.section == .subscriptions { return (sender.address, false) }
        if sender.blocked { return (String(localized: "Bloqué"), false) }
        if let days = sender.writesAgain { return (String(localized: "Écrit encore, \(days) jours après votre demande"), true) }
        if sender.state == .done {
            let done = String(localized: "Désabonné \(Self.when(sender.stateAt))")
            return (done + " · " + String(localized: "Peut encore écrire quelques jours"), false)
        }
        if sender.doubtful {
            return (String(localized: "Expéditeur douteux : se désabonner lui dirait que votre adresse existe"), true)
        }
        switch sender.state {
        case .page: return (String(localized: "Page ouverte \(Self.when(sender.stateAt)) : le désabonnement se termine chez eux"), false)
        case .mail: return (String(localized: "Mail préparé \(Self.when(sender.stateAt)) : envoyez-le pour terminer"), false)
        default: return (String(localized: "La demande en un clic n'a pas marché"), true)
        }
    }

    // MARK: Actions

    private func load() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else {
            list = NewsletterList(senders: [])
            return
        }
        if list == nil { list = await store.cache?.newsletters() }
        do {
            let loaded = try await store.client.newsletters()
            list = loaded
            failed = false
            await store.cache?.save(newsletters: loaded)
        } catch is CancellationError {
            return
        } catch {
            if model.failure(error) != nil { failed = true }
        }
    }

    /// Asked by the person, never ahead. The old mails move only once the request went through.
    private func leave(_ sender: NewsletterSender, old: OldMails) async {
        guard await unsubscribe(sender) else { return }
        if old != .keep { await store.moveOld(of: sender, toTrash: old == .trash, model: model) }
        await load()
    }

    /// False when nothing could be done. `asking`: the page is shown with its site before it opens.
    private func unsubscribe(_ sender: NewsletterSender, manual: Bool = false, asking: Bool = false) async -> Bool {
        guard store.requireOnline(), let id = sender.lastMessageId else { return false }
        working = sender.id
        defer { working = nil }
        do {
            switch try await store.client.unsubscribe(messageId: id, manual: manual) {
            case .oneClick:
                store.show(String(localized: "Désabonnement demandé à l'expéditeur."))
            case .page(let url):
                if asking {
                    senderPage = url
                } else if await UIApplication.shared.open(url) {
                    store.show(String(localized: "Page ouverte : terminez chez eux."))
                }
            case .mailto(let address):
                store.writeUnsubscribe(mailto: address, accountId: sender.accountId, recipients: sender.recipients)
            case .failed:
                store.show(String(localized: "La demande en un clic n'a pas marché"), isError: true)
                await load()
                return false
            case .unavailable:
                store.show(String(localized: "Ce message n'a pas de lien de désabonnement."), isError: true)
                return false
            }
            return true
        } catch {
            if let text = model.failure(error) { store.show(text, isError: true) }
            return false
        }
    }

    private func again(_ sender: NewsletterSender) async {
        if await unsubscribe(sender, manual: true, asking: true) { await load() }
    }

    private func finish(_ sender: NewsletterSender) async {
        guard let id = sender.lastMessageId else { return }
        do {
            try await store.client.unsubscribeDone(messageId: id)
            await load()
        } catch {
            if let text = model.failure(error) { store.show(text, isError: true) }
        }
    }

    private func block(_ sender: NewsletterSender) async {
        do {
            try await store.client.block(address: sender.address)
            store.show(String(localized: "\(sender.name) est bloqué"))
            await load()
        } catch {
            if model.failure(error) != nil { store.show(String(localized: "Le blocage n'a pas marché. Réessayez."), isError: true) }
        }
    }
}

/// The one question, at the bottom of the screen: what will happen, and what becomes of the old mails.
private struct NewsletterQuestion: View {
    let sender: NewsletterSender
    let confirm: (OldMails) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var old = OldMails.keep
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Se désabonner de \(sender.name) ?")
                    .plimailFont(18, weight: .semibold)
                    .accessibilityAddTraits(.isHeader)
                Text(explanation).plimailFont(15).foregroundStyle(Color.ink2)
                    .accessibilityIdentifier("newsletterExplanation")
                if sender.count > 0 {
                    Text("Ses anciens mails (\(sender.count))").plimailFont(13, weight: .medium).foregroundStyle(Color.ink2)
                    Card {
                        ForEach(OldMails.allCases, id: \.self) { choice in
                            Button { old = choice } label: {
                                HStack {
                                    Text(choice.title).plimailFont(15).multilineTextAlignment(.leading)
                                    Spacer(minLength: 8)
                                    if old == choice { Image(systemName: "checkmark").plimailFont(14, weight: .semibold) }
                                }
                                .padding(.horizontal, 14)
                                .frame(minHeight: 48)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(old == choice ? .isSelected : [])
                            .accessibilityIdentifier("old-\(choice)")
                            if choice != .trash { RowDivider() }
                        }
                    }
                }
                Button("Se désabonner") { confirm(old) }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("confirmNewsletter")
                Button("Annuler") { dismiss() }
                    .buttonStyle(SecondaryButtonStyle())
            }
            .foregroundStyle(Color.ink)
            .padding(20)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents(height > 0 ? [.height(height)] : [.medium])
        .presentationBackground(Color.canvas)
    }

    private var explanation: String {
        let what =
            switch sender.method {
            case .oneClick: String(localized: "Plimail demande à \(sender.name) de ne plus vous écrire.")
            case .page: String(localized: "La page de \(sender.site ?? sender.address) s'ouvre : vous terminez chez eux.")
            case .mail, .none: String(localized: "Plimail prépare le mail : vous l'envoyez.")
            }
        return sender.unchecked ? what + " " + String(localized: "Son adresse n'a pas pu être vérifiée.") : what
    }
}
