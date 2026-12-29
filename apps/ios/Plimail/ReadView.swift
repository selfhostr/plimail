import PlimailKit
import PlimailWidgetData
import QuickLook
import SwiftUI

/// the mobile mockup Read: the subject, the sender with their address always visible, the banner of
/// the hidden images, the body, the attachments, and the action bar (archive, delete, move, reply, more). Offline,
/// a message opened before shows as this phone kept it.
struct ReadView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.timeFormat) private var timeFormat
    let scope: MailScope
    // Main-actor callbacks: the "Annuler" of a toast may call them after this screen is gone.
    let onRead: @MainActor (String, Bool) -> Void
    let onStar: @MainActor (String, Bool) -> Void
    let onRemove: @MainActor (MessageSummary, Removal) -> Void
    /// The mail open (expanded): the actions of the bar are this mail's, by its id.
    @State private var current: MessageSummary
    /// The mails of the open mail's conversation, in the list's order (newest first), the open one among them; empty
    /// for a mail alone. Each can be opened in place by a tap.
    @State private var mails: [ReaderMail]
    /// The folders of the account's mailboxes, to name where a mail of the conversation sits.
    @State private var mailboxes: [Mailbox] = []
    @State private var detail: MessageDetail?
    @State private var content: MessageBody?
    @State private var bodyHeight: CGFloat = 1
    @State private var failure: String?
    @State private var showingImages = false
    @State private var moving = false
    @State private var labelling = false
    @State private var confirmingUnsubscribe = false
    /// The sender's unsubscribe page, asked about before it opens.
    @State private var senderPage: URL?
    @State private var snoozing = false
    @State private var moveTarget: Mailbox?
    @State private var confirmingDelete = false
    @State private var preview: SharedFile?
    /// The copy the preview shows, to remove once it closes.
    @State private var previewed: URL?
    @State private var shared: SharedFile?
    @State private var downloading: String?
    /// The OpenPGP reading of a signed or encrypted message.
    @State private var pgp: PGPReader?
    /// The task that reads it: stopped when the message changes or the reader goes.
    @State private var pgpTask: Task<Void, Never>?
    /// The sender's address shown with a tap on the name, when the user turned it off beside the name.
    @State private var assisting = false
    @State private var aiReply: String?

    init(
        summary: MessageSummary, conversation: [MessageSummary], scope: MailScope,
        onRead: @escaping @MainActor (String, Bool) -> Void, onStar: @escaping @MainActor (String, Bool) -> Void,
        onRemove: @escaping @MainActor (MessageSummary, Removal) -> Void
    ) {
        _current = State(initialValue: summary)
        // The mails the list shows of the conversation, at once; the server completes them.
        _mails = State(initialValue: conversation.count > 1 ? conversation.map { ReaderMail(summary: $0, folder: nil) } : [])
        self.scope = scope
        self.onRead = onRead
        self.onStar = onStar
        self.onRemove = onRemove
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if mails.count > 1 {
                        conversationView
                    } else {
                        participants
                        subjectText
                        mailContent
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            // The open mail comes into view when another is opened in place or its conversation has loaded.
            .onChange(of: current.id) { _, id in withAnimation { proxy.scrollTo(id, anchor: .top) } }
            .onChange(of: mails.count) { if mails.count > 1 { proxy.scrollTo(current.id, anchor: .top) } }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationBarBackButtonHidden(true)
        .toolbar(.hidden, for: .navigationBar)
        .toolbar(.hidden, for: .tabBar)
        .background(PopGestureEnabler())
        .safeAreaInset(edge: .bottom, spacing: 0) { actionBar }
        .task(id: current.id) { await load() }
        .task(id: ConversationKey(thread: current.conversation?.threadId ?? detail?.threadId)) { await loadConversation() }
        .task { mailboxes = (try? await store.mailboxes(accountId: current.accountId)) ?? [] }
        .task { if store.promotions == nil { await store.loadPromotions() } }
        .onDisappear { pgpTask?.cancel() }
        // A reply or a forward that left (here or on another device), a read or a star: the headers follow.
        .onChange(of: store.flagsRevision) {
            for change in store.liveFlags {
                if detail?.id == change.id { detail?.apply(change) }
                if current.id == change.id { current.apply(change) }
                if let index = mails.firstIndex(where: { $0.id == change.id }) { mails[index].summary.apply(change) }
            }
        }
        // The reader closes once the sheet is gone: popping it while the sheet still animates out can be ignored.
        .sheet(
            isPresented: $moving,
            onDismiss: {
                if let target = moveTarget {
                    moveTarget = nil
                    remove(.move(target))
                }
            }
        ) {
            if let detail {
                MoveSheet(accountId: detail.accountId, currentPath: detail.folder) { mailbox in
                    moveTarget = mailbox
                }
            }
        }
        .themedConfirmation(String(localized: "Supprimer définitivement ce message ?"), isPresented: $confirmingDelete) {
            [MenuAction(title: String(localized: "Supprimer"), role: .destructive, identifier: "confirmDeleteMessage") { remove(.trash) }]
        }
        // The copy goes with its preview. A shared one stays until the next launch: another app may still be reading it.
        .sheet(item: $preview, onDismiss: { previewed.map(AttachmentFile.remove); previewed = nil }) { file in
            QuickLookSheet(url: file.url).ignoresSafeArea()
        }
        .sheet(item: $shared) { file in ActivitySheet(url: file.url).presentationDetents([.medium, .large]) }
        .sheet(isPresented: $labelling) {
            LabelPickerSheet(current: [detail?.labels ?? current.labels ?? []]) { add, remove in
                Task { await applyLabels(add: add, remove: remove) }
            }
        }
        .themedConfirmation(
            String(localized: "Se désabonner de cette liste ?"), isPresented: $confirmingUnsubscribe,
            message: String(localized: "L'expéditeur sera prévenu que vous ne souhaitez plus recevoir ses mails.")
        ) {
            [MenuAction(title: String(localized: "Se désabonner"), identifier: "confirmUnsubscribe") { Task { await unsubscribe() } }]
        }
        // The sender's site is shown before the browser opens it.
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
        .sheet(isPresented: $snoozing) {
            SnoozeSheet { date in remove(.snooze(date)) }
        }
        .sheet(
            isPresented: $assisting,
            onDismiss: {
                // The composer opens once the assistant's sheet is gone.
                if let text = aiReply {
                    aiReply = nil
                    answerWithAI(text)
                }
            }
        ) {
            AIMailSheet(client: store.client, messageId: current.id) { text in
                aiReply = text
                assisting = false
            }
        }
        .sheet(isPresented: unlocking) {
            if let pgp { PGPUnlockSheet(reader: pgp, client: store.client) }
        }
    }

    private var subjectText: some View {
        Text(subject)
            .plimailFont(20, weight: .semibold)
            .lineSpacing(3)
            .foregroundStyle(Color.ink)
            .textSelection(.enabled)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("readSubject")
    }

    /// What the open mail shows under its sender: labels, what the server knows of it, attachments, OpenPGP, the
    /// banner of the hidden images, the body.
    @ViewBuilder private var mailContent: some View {
        if filedAsPromotion { promotionBanner }
        LabelChips(labels: store.labels(of: detail?.labels ?? current.labels))
        signalsLine
        // An encrypted message's parts on the server are its ciphertext: the decrypted files show instead.
        if pgp?.isEncrypted != true, let attachments = content?.attachments, !attachments.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(attachments) { attachment in
                    AttachmentRow(
                        attachment: attachment, downloading: downloading == attachment.part,
                        action: { Task { await open(attachment) } },
                        share: { Task { await share(attachment) } })
                }
            }
        }
        if let pgp {
            PGPBanner(reader: pgp) {
                let client = store.client
                Task { await pgp.decrypt(client: client, interactive: true) }
            }
        }
        if content?.remoteImagesBlocked == true { imagesBanner }
        bodyArea
    }

    /// The conversation: its subject, how many mails, then every mail in the list's order, the open one expanded in
    /// place and the others as one line each.
    @ViewBuilder private var conversationView: some View {
        // The opener's subject (the oldest mail), as the list's frame says it.
        let opener = mails.last?.summary.subject?.trimmingCharacters(in: .whitespaces)
        Text(opener?.isEmpty == false ? opener! : subject)
            .plimailFont(20, weight: .semibold)
            .lineSpacing(3)
            .foregroundStyle(Color.ink)
            .textSelection(.enabled)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("readSubject")
        Text(String(localized: "Conversation de \(mails.count) mails"))
            .plimailFont(13)
            .foregroundStyle(Color.ink2)
            .accessibilityIdentifier("conversationOf")
        ForEach(mails) { mail in
            if mail.id == current.id {
                VStack(alignment: .leading, spacing: 14) {
                    if let place = placeLabel(mail) {
                        FolderTag(text: place)
                    }
                    participants
                    mailContent
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.lineStrong, lineWidth: 1))
                .id(mail.id)
                .accessibilityIdentifier("openMail")
            } else {
                ReaderMailRow(
                    mail: mail.summary, place: placeLabel(mail), ownSent: isOwnSent(mail), ownAddresses: store.ownAddresses
                ) { current = mail.summary }
                .id(mail.id)
            }
        }
    }

    /// Where a mail sits when it is not in the folder the list shows: « Archives », « Envoyés ». Nil in the list's folder.
    private func placeLabel(_ mail: ReaderMail) -> String? {
        if mail.summary.isContext { return String(localized: "Envoyés") }
        guard let folder = mail.folder, folder != listPath else { return nil }
        return mailboxes.first { $0.accountId == mail.summary.accountId && $0.path == folder }?.title
            ?? folder.split(whereSeparator: { "/.".contains($0) }).last.map(String.init) ?? folder
    }

    /// The folder the list was reading when the mail was opened.
    private var listPath: String {
        if case .mailbox(let mailbox) = scope { return mailbox.path }
        return "INBOX"
    }

    /// The user's own reply, in a Sent folder: shown with the conversation, never moved or deleted from here.
    private func isOwnSent(_ mail: ReaderMail) -> Bool {
        if mail.summary.isContext { return true }
        guard let folder = mail.folder else { return false }
        return mailboxes.first { $0.accountId == mail.summary.accountId && $0.path == folder }?.role == .sent
    }

    /// The open mail is already in the account's Archives: archiving it again would do nothing.
    private var currentIsArchived: Bool {
        guard let detail else { return false }
        return mailboxes.first { $0.accountId == detail.accountId && $0.path == detail.folder }?.role == .archive
    }

    /// The open mail is the user's own sent reply: its Archiver, Supprimer, Déplacer and Indésirable stay off.
    private var currentIsOwnSent: Bool {
        mails.first { $0.id == current.id }.map(isOwnSent) ?? false
            || detail.map { detail in
                mailboxes.first { $0.accountId == detail.accountId && $0.path == detail.folder }?.role == .sent
            } ?? false
    }

    /// `detail` when it is the open mail's: when another mail takes its place, the last one's stays for a moment.
    private var openDetail: MessageDetail? { detail?.id == current.id ? detail : nil }

    /// The prompt for a key's passphrase is open while the reader asks for one; closing it cancels.
    private var unlocking: Binding<Bool> {
        Binding(
            get: { pgp?.asking != nil },
            set: { open in if !open { pgp?.cancelUnlock() } })
    }

    private var subject: String {
        let protected = pgp?.plain?.subject ?? ""
        let text = protected.isEmpty ? detail?.subject ?? current.subject ?? "" : protected
        return text.isEmpty ? String(localized: "(sans objet)") : text
    }

    /// The top line: back, the sender's avatar, name and "À mailbox · time", and the summary capsule.
    private var header: some View {
        let name = openDetail?.from?.label ?? current.sender
        return HStack(spacing: 0) {
            Button { dismiss() } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 19, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.leading, 4)
            .accessibilityLabel("Retour")
            .accessibilityIdentifier("backButton")
            HStack(spacing: 10) {
                SenderAvatar(
                    initial: current.senderInitial, background: Color.selected, domain: current.faviconDomain,
                    client: store.sample == nil ? store.client : nil, chosen: false)
                    // Another mail: another avatar, with nothing left of the last sender's icon.
                    .id(current.id)
                VStack(alignment: .leading, spacing: 0) {
                    Text(name)
                        .plimailFont(15, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                        .accessibilityIdentifier("senderName")
                    Text(recipientsLine)
                        .plimailFont(13)
                        .foregroundStyle(Color.ink2)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if AIAvailability.shared.ready || store.sample != nil {
                Button { assisting = true } label: {
                    Image(systemName: "sparkles")
                        .font(.system(size: 21, weight: .regular))
                        .foregroundStyle(Color.ink)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, 8)
                .accessibilityLabel("Assistant")
                .accessibilityIdentifier("summaryButton")
            }
        }
        .frame(height: 52)
    }

    private var senderEmail: String { detail?.from?.email ?? current.fromEmail ?? "" }

    private var senderHasAddress: Bool {
        let name = detail?.from?.label ?? current.sender
        return !senderEmail.isEmpty && senderEmail.caseInsensitiveCompare(name) != .orderedSame
    }

    /// Always shown: the name alone cannot tell two people apart, nor stop a display name from passing for someone
    /// else's, so the sender, the recipients and the copies each carry their address.


    private var participants: some View {
        VStack(alignment: .leading, spacing: 4) {
            if senderHasAddress {
                let from = detail?.from ?? current.fromEmail.map { MailAddress(name: current.fromName ?? "", email: $0) }
                if let from { participantLine(String(localized: "De"), [from]).accessibilityIdentifier("senderEmail") }
            }
            if let to = detail?.to, !to.isEmpty { participantLine(String(localized: "À"), to) }
            if let cc = detail?.cc, !cc.isEmpty { participantLine(String(localized: "Cc"), cc) }
            // As on the web: said of the user's own address too, the easiest one to write as a sender.
            if content?.senderWarning == true {
                Text(MailWarning.senderNotConfirmed.text)
                    .plimailFont(13)
                    .foregroundStyle(Color.inkBody)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("senderWarning")
            }
        }
    }

    /// "À  Anna Rey <anna@example.ch>, bob@x.ch": the name, then its address in the quieter colour.
    private func participantLine(_ label: String, _ people: [MailAddress]) -> some View {
        var text = AttributedString(label + "  ")
        text.foregroundColor = Color.ink2
        for (index, person) in people.enumerated() {
            if index > 0 { text += AttributedString(", ") }
            let name = person.name.trimmingCharacters(in: .whitespaces)
            if name.isEmpty {
                var email = AttributedString(person.email)
                email.foregroundColor = Color.inkBody
                text += email
            } else {
                var shown = AttributedString(name + " ")
                shown.foregroundColor = Color.inkBody
                var email = AttributedString("<\(person.email)>")
                email.foregroundColor = Color.ink2
                text += shown + email
            }
        }
        return Text(text)
            .plimailFont(13)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// "À Perso · aujourd'hui 10:42": never "moi", the mailbox that received the mail says more.
    private var recipientsLine: String {
        let own = store.ownAddresses
        let mailbox = store.account(detail?.accountId ?? current.accountId)?.name
        var names: [String] = []
        for recipient in (detail?.to ?? []) + (detail?.cc ?? []) {
            let name = own.contains(recipient.email.lowercased()) ? (mailbox ?? recipient.label) : recipient.label
            if !names.contains(name) { names.append(name) }
        }
        let to = names.isEmpty ? nil : String(localized: "À \(names.joined(separator: ", "))")
        let date = (detail?.date ?? current.date)?.readLabel(timeFormat)
        return [to, date].compactMap { $0 }.joined(separator: " · ")
    }

    /// "Répondu à tous · 3 traceurs bloqués": what the server knows of the mail, quiet, under its labels.
    @ViewBuilder private var signalsLine: some View {
        let marks = (detail?.replyMarks ?? current.replyMarks).flatMap { $0.isEmpty ? nil : $0 }
        let trackers = content?.trackers.flatMap { $0.label == nil ? nil : $0 }
        if marks != nil || trackers != nil {
            HStack(spacing: 12) {
                if let marks, let label = marks.label {
                    HStack(spacing: 4) {
                        ForEach(marks.symbols, id: \.self) { Image(systemName: $0).accessibilityHidden(true) }
                        Text(label)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("readReplyMarks")
                }
                if let trackers, let label = trackers.label {
                    HStack(spacing: 4) {
                        Image(systemName: "eye.slash").accessibilityHidden(true)
                        Text(label)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(trackers.detail.map { "\(label) : \($0)" } ?? label))
                    .accessibilityIdentifier("readTrackers")
                }
            }
            .plimailFont(13)
            .foregroundStyle(Color.ink2)
            .lineLimit(1)
        }
    }

    private var imagesBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: "photo").plimailFont(15).foregroundStyle(Color.ink2)
            Text("Images masquées pour protéger votre vie privée.")
                .plimailFont(13)
                .foregroundStyle(Color.inkBody)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task { await showImages() }
            } label: {
                Group {
                    if showingImages { ProgressView().controlSize(.small) } else { Text("Afficher") }
                }
                .plimailFont(13, weight: .medium)
                .foregroundStyle(Color.ink)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .background(Color.lineStrong, in: RoundedRectangle(cornerRadius: 8))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(showingImages)
            .accessibilityIdentifier("showImagesButton")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
    }

    @ViewBuilder private var bodyArea: some View {
        if let pgp, pgp.isEncrypted {
            // Never the server's body of an encrypted message: it is the ciphertext's wrapper.
            if let plain = pgp.plain { PGPPlainView(plain: plain) }
        } else if let signed = pgp?.signedText {
            // A good signature inside the text: what it covers, and nothing else of the message.
            PGPPlainText(text: signed)
        } else if let content {
            MessageBodyView(
                messageId: current.id, content: content, client: store.sample == nil ? store.client : nil,
                height: $bodyHeight,
                onMailto: { url in
                    if let draft = Draft(mailto: url) { store.write(draft) }
                }
            )
            .frame(height: bodyHeight)
        } else if let failure {
            VStack(alignment: .leading, spacing: 12) {
                ErrorText(message: failure)
                Button("Réessayer") { Task { await load() } }
                    .plimailFont(15, weight: .medium)
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
            }
        } else {
            ProgressView().tint(Color.ink2).frame(maxWidth: .infinity, minHeight: 120)
        }
    }

    /// "Plus": the state of the message, then where it goes and what is done with it.
    private func moreSections() -> [MenuSection] {
        let read = detail?.isRead == true
        let starred = detail?.isStarred == true
        var state = [
            MenuAction(
                title: read ? String(localized: "Marquer non lu") : String(localized: "Marquer lu"),
                symbol: read ? "envelope.badge" : "envelope.open", identifier: "readToggleButton"
            ) { Task { await setRead(!read) } },
            MenuAction(
                title: starred ? String(localized: "Retirer l'étoile") : String(localized: "Étoile"),
                symbol: starred ? "star.slash" : "star", identifier: "starToggleButton"
            ) { Task { await toggleStar() } },
        ]
        if detail?.folder.lowercased() == "snoozed" {
            state.append(
                MenuAction(
                    title: String(localized: "Remettre dans la boîte maintenant"), symbol: "tray.and.arrow.down",
                    identifier: "wakeButton"
                ) { remove(.wake) })
        } else {
            state.append(MenuAction(title: String(localized: "Plus tard…"), symbol: "clock", identifier: "snoozeButton") { snoozing = true })
        }
        var more: [MenuAction] = []
        if AIAvailability.shared.ready {
            more.append(MenuAction(title: String(localized: "Assistant"), symbol: "sparkles", identifier: "aiButton") { assisting = true })
        }
        more.append(
            MenuAction(title: String(localized: "Étiquettes…"), symbol: "tag", identifier: "labelsButton") {
                if store.requireOnline() { labelling = true }
            })
        more.append(
            MenuAction(
                title: inJunk ? String(localized: "Pas indésirable") : String(localized: "Indésirable"),
                symbol: inJunk ? "tray.and.arrow.down" : "xmark.bin", enabled: !currentIsOwnSent, identifier: "junkButton"
            ) { remove(inJunk ? .notSpam : .spam) })
        if detail?.listUnsubscribe?.isEmpty == false {
            let done = detail?.unsubscribed == true
            more.append(
                MenuAction(
                    title: done ? String(localized: "Désabonné") : String(localized: "Se désabonner"),
                    symbol: "envelope.badge.shield.half.filled", enabled: !done, identifier: "unsubscribeButton"
                ) { confirmingUnsubscribe = true })
        }
        return [MenuSection(state), MenuSection(more)]
    }

    private var actionBar: some View {
        HStack(spacing: 0) {
            ActionButton(symbol: "archivebox", title: String(localized: "Archiver")) { remove(.archive) }
                .disabled(currentIsOwnSent || currentIsArchived)
                .accessibilityIdentifier("archiveButton")
            ActionButton(symbol: "trash", title: String(localized: "Supprimer")) {
                if !scope.deletesPermanently { remove(.trash) } else if store.requireOnline() { confirmingDelete = true }
            }
            .disabled(currentIsOwnSent)
            .accessibilityIdentifier("deleteButton")
            ActionButton(symbol: "folder", title: String(localized: "Déplacer")) { if store.requireOnline() { moving = true } }
                .disabled(currentIsOwnSent)
                .accessibilityIdentifier("moveButton")
            // One "Répondre" that offers the three answers, as Apple Mail does.
            ThemedMenu(actions: {
                [
                    MenuAction(title: String(localized: "Répondre"), symbol: "arrowshape.turn.up.left", identifier: "replyMenuReply") {
                        answer(.reply)
                    },
                    MenuAction(
                        title: String(localized: "Répondre à tous"), symbol: "arrowshape.turn.up.left.2", identifier: "replyMenuAll"
                    ) { answer(.replyAll) },
                    MenuAction(
                        title: String(localized: "Transférer"), symbol: "arrowshape.turn.up.right", identifier: "replyMenuForward"
                    ) { answer(.forward) },
                ]
            }) {
                ActionLabel(symbol: "arrowshape.turn.up.left", title: String(localized: "Répondre"))
            }
            .accessibilityIdentifier("replyButton")
            ThemedMenu(sections: moreSections) {
                ActionLabel(symbol: "ellipsis.circle", title: String(localized: "Plus"))
            }
            .accessibilityIdentifier("moreButton")
        }
        .disabled(detail == nil)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Color.surfaceRaised.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { RowDivider() }
    }

    // MARK: Actions

    /// What the conversation view follows: the thread the open mail names.
    private struct ConversationKey: Equatable {
        let thread: String?
    }

    /// The conversation's mails, from every folder: those the list showed keep their row, the others (in Archives,
    /// Envoyés, or behind « Voir les N autres ») join in date order, each with its folder. A failure leaves what the
    /// list gave, or the mail alone.
    private func loadConversation() async {
        guard store.sample == nil, let id = current.conversation?.threadId ?? detail?.threadId else { return }
        let opened = current.id
        guard let found = try? await store.client.conversation(id: id, unified: scope == .all), !Task.isCancelled else { return }
        // In one account's list the conversation is that account's; the unified inbox spans them.
        let account = current.accountId
        let mine = found.filter { scope == .all || $0.message.accountId == account }
        guard mine.count > 1, mine.contains(where: { $0.message.id == opened }) else { return }
        let known = Dictionary(mails.map { ($0.id, $0.summary) }, uniquingKeysWith: { first, _ in first })
        mails = mine.map { mail in
            var row = known[mail.message.id] ?? mail.message
            return ReaderMail(summary: row, folder: mail.folder)
        }
        // The summaries the list gave carry their conversation and role; the others are the user's own sent mail by
        // the folder they sit in (`isOwnSent`).
        await store.learnFolders(of: mine.map(\.message.accountId))
    }

    private func load() async {
        let store = self.store
        let model = self.model
        detail = nil
        content = nil
        failure = nil
        pgp?.cancelUnlock()
        pgp = nil
        pgpTask?.cancel()
        pgpTask = nil
        bodyHeight = 1
        if let sample = store.sample {
            detail = sample.detail
            content = sample.body
            return
        }
        store.whileWaitingBegan()
        defer { store.whileWaitingEnded() }
        let client = store.client
        let id = current.id
        if store.isOffline, let kept = await store.keptMessage(id: id) {
            detail = kept.detail
            content = kept.body
            await readPGP(kept.detail, kept.body, client: client)
            return
        }
        do {
            async let headers = client.message(id: id)
            async let body = client.body(messageId: id)
            // A message opened before shows at once as this phone kept it, and the server's copy replaces it. Not an
            // OpenPGP one: its body is drawn only once its reading has started.
            if let kept = await store.keptMessage(id: id), kept.body.pgp == nil, current.id == id, detail == nil {
                detail = kept.detail
                content = kept.body
            }
            let (loadedDetail, loadedBody) = try await (headers, body)
            // Stepped to another message meanwhile: this answer is not for the screen any more.
            guard current.id == id else { return }
            detail = loadedDetail
            content = loadedBody
            store.remember(loadedDetail, body: loadedBody)
            // Not awaited: the verdict or the decryption must not hold up marking the message read.
            pgpTask = Task { await readPGP(loadedDetail, loadedBody, client: client) }
            if !loadedDetail.isRead {
                try await client.setRead(messageId: id, true)
                detail?.isRead = true
                if let index = mails.firstIndex(where: { $0.id == id }) { mails[index].summary.isRead = true }
                onRead(id, true)
                await PushCenter.shared.refreshBadge(client: client)
            }
        } catch {
            guard let message = model.failure(error), current.id == id else { return }
            if detail == nil || content == nil {
                // The server out of reach: the copy this phone kept, if it was opened before.
                if let kept = await store.keptMessage(id: id), current.id == id {
                    detail = kept.detail
                    content = kept.body
                    await readPGP(kept.detail, kept.body, client: client)
                } else {
                    failure = String(localized: "Impossible d'afficher ce message.") + " " + message
                }
            }
        }
    }

    /// A signed or encrypted message: its OpenPGP reading, for this message only. Offline, the source cannot be
    /// fetched and the banner says so; the phone keeps no plaintext to show instead.
    private func readPGP(_ detail: MessageDetail, _ body: MessageBody, client: PlimailClient) async {
        guard let kind = body.pgp, current.id == detail.id, pgp == nil else { return }
        let reader = PGPReader(messageId: detail.id, kind: kind, sender: detail.from?.email)
        pgp = reader
        await reader.start(client: client)
    }

    private func showImages() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else { return }
        let id = current.id
        showingImages = true
        defer { showingImages = false }
        do {
            let withImages = try await store.client.body(messageId: id, remoteImages: true)
            // Not over the body of the message stepped to meanwhile.
            if current.id == id { content = withImages }
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }

    /// Read or unread at once, with "Annuler" in the toast to put it back.
    private func setRead(_ read: Bool) async {
        guard store.requireOnline() else { return }
        let store = self.store
        let model = self.model
        guard let id = detail?.id else { return }
        // Shown at once, in the reader and in the list; put back if the server refuses.
        let before = detail?.isRead ?? !read
        detail?.isRead = read
        onRead(id, read)
        do {
            if store.sample == nil {
                try await store.client.setRead(messageId: id, read)
                await PushCenter.shared.refreshBadge(client: store.client)
            }
            let shown = $detail
            let onRead = self.onRead
            store.show(
                read ? String(localized: "Marqué comme lu") : String(localized: "Marqué comme non lu"),
                undo: {
                    shown.wrappedValue?.isRead = !read
                    onRead(id, !read)
                    if store.sample == nil { Task { try? await store.client.setRead(messageId: id, !read) } }
                })
        } catch {
            detail?.isRead = before
            onRead(id, before)
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }

    private func toggleStar() async {
        guard store.requireOnline() else { return }
        let store = self.store
        let model = self.model
        guard let detail else { return }
        let id = detail.id
        let starred = !detail.isStarred
        self.detail?.isStarred = starred
        onStar(id, starred)
        do {
            if store.sample == nil { try await store.client.setStarred(messageId: id, starred) }
            let shown = $detail
            let onStar = self.onStar
            store.show(
                starred ? String(localized: "Message avec étoile") : String(localized: "Étoile retirée"),
                undo: {
                    shown.wrappedValue?.isStarred = !starred
                    onStar(id, !starred)
                    if store.sample == nil { Task { try? await store.client.setStarred(messageId: id, !starred) } }
                })
        } catch {
            self.detail?.isStarred = !starred
            onStar(id, !starred)
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }

    /// The message sits in a Junk folder: « Pas indésirable » puts it back.
    private var inJunk: Bool {
        if case .mailbox(let mailbox) = scope, mailbox.role == .junk { return true }
        if let detail, store.folders[detail.accountId]?.contains(where: { $0.path == detail.folder && $0.role == .junk }) == true {
            return true
        }
        let folder = detail?.folder.lowercased() ?? ""
        return folder == "junk" || folder == "spam" || folder.hasSuffix(".junk") || folder.hasSuffix("/junk")
    }

    /// Puts and takes labels on the open message; the lists read their rows again once the server has answered.
    private func applyLabels(add: [String], remove: [String]) async {
        guard store.requireOnline(), let id = detail?.id else { return }
        let before = detail?.labels ?? current.labels
        let after = LabelEdit.apply(before, add: add, remove: remove)
        detail?.labels = after
        current.labels = after
        guard store.sample == nil else { return }
        do {
            let failed = try await store.client.applyLabels(messageIds: [id], add: add, remove: remove)
            if failed.isEmpty { return }
            detail?.labels = before
            current.labels = before
            store.show(String(localized: "Ce message n'a pas pu être étiqueté."), isError: true)
        } catch {
            detail?.labels = before
            current.labels = before
            if let text = model.failure(error) { store.show(text, isError: true) }
            return
        }
        store.mailChanged()
    }

    /// One click when the sender offers it; else their page, asked about first, or a mail to send, written from the
    /// address that receives theirs.
    private func unsubscribe() async {
        guard store.requireOnline(), let detail else { return }
        let id = detail.id
        do {
            let outcome = try await store.client.unsubscribe(messageId: id)
            switch outcome {
            case .oneClick:
                // Not on the mail opened in place while the request was away.
                if self.detail?.id == id { self.detail?.unsubscribeState = .done }
                store.show(String(localized: "Désabonnement demandé à l'expéditeur."))
            case .page(let url):
                senderPage = url
            case .mailto(let address):
                let recipients = (detail.to + detail.cc).map(\.email) + (detail.deliveryAddresses ?? [])
                store.writeUnsubscribe(mailto: address, accountId: detail.accountId, recipients: recipients)
            case .failed:
                store.show(String(localized: "La demande en un clic n'a pas marché. Réessayez depuis Newsletters."), isError: true)
            case .unavailable:
                store.show(String(localized: "Ce message n'a pas de lien de désabonnement."), isError: true)
            }
        } catch {
            if let text = model.failure(error) { store.show(text, isError: true) }
        }
    }

    // MARK: Promotions

    private var filedAsPromotion: Bool {
        guard let detail, detail.id == current.id else { return false }
        return store.promotions?.isPromotions(folder: detail.folder, accountId: detail.accountId) == true
    }

    private var promotionBanner: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                Task { await notPromotion() }
            } label: {
                Label("Ce n'est pas une promotion", systemImage: "tray.and.arrow.down")
                    .plimailFont(15, weight: .medium)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(store.isOffline ? Color.ink3 : Color.ink)
            .disabled(store.isOffline)
            .accessibilityIdentifier("notPromotionButton")
            if store.isOffline {
                Text("Hors ligne").plimailFont(13).foregroundStyle(Color.ink2).frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, 12)
        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 10))
    }

    /// Back to the inbox, and its sender stays there; « Annuler » puts both back.
    private func notPromotion() async {
        guard store.requireOnline(), let id = detail?.id else { return }
        let store = self.store
        let model = self.model
        do {
            let result = try await store.client.notPromotion(messageId: id)
            // A mail that moved under an id the server did not give cannot be named by the undo.
            let undoId = result.id ?? (result.moved ? nil : id)
            var undo: (@MainActor () -> Void)?
            if let undoId {
                undo = {
                    Task {
                        do {
                            try await store.client.undoNotPromotion(messageId: undoId, refile: result.moved)
                        } catch {
                            if let text = model.failure(error) { store.show(text, isError: true) }
                        }
                        store.mailChanged()
                    }
                }
            }
            store.show(String(localized: "Remis dans la Réception."), undo: undo)
            store.mailChanged()
            dismiss()
        } catch {
            if let text = model.failure(error) { store.show(text, isError: true) }
        }
    }

    private func remove(_ removal: Removal) {
        guard store.requireOnline() else { return }
        // The open mail alone, by its id: never its conversation, never another mail of it.
        onRemove(current, removal)
        dismiss()
    }

    private func answer(_ kind: Draft.Kind) {
        guard let detail else { return }
        store.write(
            Draft.answering(kind, to: detail, bodyText: content?.plainText, ownAddresses: store.ownAddresses))
    }

    private func answerWithAI(_ text: String) {
        guard let detail else { return }
        var draft = Draft.answering(.reply, to: detail, bodyText: content?.plainText, ownAddresses: store.ownAddresses)
        draft.body = text
        store.write(draft)
    }

    private func open(_ attachment: Attachment) async {
        let file = await download(attachment)
        previewed = file
        preview = file.map(SharedFile.init)
    }

    private func share(_ attachment: Attachment) async {
        shared = await download(attachment).map(SharedFile.init)
    }

    /// The attachment as a file in the temporary folder, named with its extension; nil in the previews or when the
    /// download failed (the failure is always shown: a tap must never end in silence). One download at a time, so a
    /// second tap cannot present a second sheet over the first.
    private func download(_ attachment: Attachment) async -> URL? {
        let store = self.store
        let model = self.model
        guard store.sample == nil, downloading == nil, preview == nil, shared == nil else { return nil }
        downloading = attachment.part
        store.whileWaitingBegan()
        defer {
            downloading = nil
            store.whileWaitingEnded()
        }
        do {
            // The copy this phone kept comes first: it opens with no network, or with a server that does not answer.
            if let kept = await store.cache?.keptAttachment(messageId: current.id, part: attachment.part), !kept.isEmpty {
                return try AttachmentFile.write(
                    kept, for: attachment, messageId: current.id, in: FileManager.default.temporaryDirectory)
            }
            if store.isOffline {
                store.show(String(localized: "Cette pièce jointe n'est pas gardée sur le téléphone."), isError: true)
                return nil
            }
            let data = try await store.client.attachment(messageId: current.id, part: attachment.part)
            guard !data.isEmpty else { throw URLError(.zeroByteResource) }
            return try AttachmentFile.write(
                data, for: attachment, messageId: current.id, in: FileManager.default.temporaryDirectory)
        } catch {
            // `failure` is nil for a cancelled task or an ended session, which the app already handles.
            if let message = model.failure(error) {
                store.show(message, isError: true)
            } else if case PlimailError.unauthorized = error {
            } else if !(error is CancellationError) {
                store.show(String(localized: "Impossible d'ouvrir la pièce jointe."), isError: true)
            }
            return nil
        }
    }
}

/// QuickLook on a downloaded file, in a sheet with its own Done button.
struct QuickLookSheet: UIViewControllerRepresentable {
    let url: URL
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    func makeUIViewController(context: Context) -> UINavigationController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        controller.navigationItem.leftBarButtonItem = UIBarButtonItem(
            systemItem: .done, primaryAction: UIAction { _ in dismiss() })
        return UINavigationController(rootViewController: controller)
    }

    func updateUIViewController(_ controller: UINavigationController, context: Context) {}

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let item: URL
        init(url: URL) { item = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
            item as NSURL
        }
    }
}

/// The system share sheet for a downloaded file.
private struct ActivitySheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct SharedFile: Identifiable {
    let url: URL
    var id: URL { url }
}

/// An icon alone, in the action bar; the title is its accessibility label.
private struct ActionLabel: View {
    let symbol: String
    let title: String

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 22, weight: .regular))
            .foregroundStyle(Color.ink)
            .frame(maxWidth: .infinity, minHeight: 48)
            .contentShape(Rectangle())
            .accessibilityLabel(title)
    }
}

/// Lets the edge swipe pop the reader: the system bar that carries the gesture is hidden, and its own delegate then refuses it.
/// Only while the reader is there and has a screen under it: a swipe that begins on the last screen of the stack leaves the
/// whole stack deaf to every touch, until the app is closed.
private struct PopGestureEnabler: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController { Probe() }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}

    private final class Probe: UIViewController, UIGestureRecognizerDelegate {
        private weak var gesture: UIGestureRecognizer?
        private weak var stack: UINavigationController?
        private weak var before: (any UIGestureRecognizerDelegate)?

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard let found = navigationController?.interactivePopGestureRecognizer, found.delegate !== self else { return }
            (gesture, stack, before) = (found, navigationController, found.delegate)
            found.delegate = self
            found.isEnabled = true
        }

        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            if gesture?.delegate === self { gesture?.delegate = before }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let stack else { return false }
            return stack.viewControllers.count > 1 && stack.transitionCoordinator == nil
        }
    }
}

private struct ActionButton: View {
    let symbol: String
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) { ActionLabel(symbol: symbol, title: title) }
            .buttonStyle(.plain)
    }
}

struct AttachmentRow: View {
    let attachment: Attachment
    let downloading: Bool
    let action: () -> Void
    var share: (() -> Void)?

    var body: some View {
        HStack(spacing: 4) {
            open
            if let share {
                Button(action: share) {
                    Image(systemName: "square.and.arrow.up").plimailFont(17)
                        .foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(downloading)
                .accessibilityLabel("Partager \(attachment.filename)")
                .accessibilityIdentifier("shareAttachment")
            }
        }
    }

    private var open: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Text(attachment.badge)
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(isPDF ? Color.warningInk : Color.ink2)
                    .frame(width: 28, height: 32)
                    .background(isPDF ? Color.warning.opacity(0.12) : Color.lineStrong, in: RoundedRectangle(cornerRadius: 4))
                VStack(alignment: .leading, spacing: 0) {
                    Text(attachment.filename.isEmpty ? String(localized: "Pièce jointe") : attachment.filename)
                        .plimailFont(13)
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(Int64(attachment.size).formatted(.byteCount(style: .file)))
                        .plimailFont(12)
                        .foregroundStyle(Color.ink2)
                }
                if downloading { ProgressView().controlSize(.small) }
            }
            .padding(.horizontal, 12)
            .frame(height: 52)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.line, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(downloading)
        .accessibilityLabel("\(attachment.filename), \(Int64(attachment.size).formatted(.byteCount(style: .file)))")
        .accessibilityHint("Ouvre la pièce jointe")
    }

    private var isPDF: Bool { attachment.type == "application/pdf" || attachment.badge == "PDF" }
}

/// The mailboxes of the message's account, to move it to one of them.
struct MoveSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let accountId: String
    let currentPath: String
    let choose: (Mailbox) -> Void
    @State private var mailboxes: [Mailbox]?
    /// The folders of the user's other accounts, to move the message there.
    @State private var others: [OtherAccount] = []
    /// Why the list is empty: the app's toast is behind this sheet.
    @State private var failure: String?

    private struct OtherAccount: Identifiable {
        let account: MailAccount
        let mailboxes: [Mailbox]
        var id: String { account.id }
    }

    private var targets: [Mailbox] { (mailboxes ?? []).filter { $0.path != currentPath } }

    private func choice(_ mailbox: Mailbox) -> some View {
        Button {
            dismiss()
            choose(mailbox)
        } label: {
            HStack {
                Text(mailbox.title).plimailFont(16).foregroundStyle(Color.ink)
                Spacer()
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .overlay(alignment: .bottom) { RowDivider() }
        .accessibilityIdentifier("moveTo-\(mailbox.path)")
    }

    private func header(_ account: MailAccount) -> some View {
        Text(account.name.isEmpty ? account.email : "\(account.name) · \(account.email)")
            .plimailFont(13, weight: .semibold)
            .foregroundStyle(Color.ink2)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
            .accessibilityAddTraits(.isHeader)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                if mailboxes == nil {
                    ProgressView().tint(Color.ink2).frame(maxWidth: .infinity).padding(32)
                } else if targets.isEmpty && others.isEmpty {
                    EmptyState(text: failure ?? String(localized: "Aucun autre dossier."))
                        .frame(maxWidth: .infinity)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        if !others.isEmpty, let own = store.account(accountId) { header(own) }
                        if !targets.isEmpty {
                            Card { ForEach(targets) { choice($0) } }
                        }
                        // A folder of another account: the server copies the message there, checks the copy, then
                        // removes the original.
                        ForEach(others) { other in
                            header(other.account).padding(.top, 8)
                            Card { ForEach(other.mailboxes) { choice($0) } }
                        }
                    }
                    .padding(16)
                }
            }
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle("Déplacer vers")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }.foregroundStyle(Color.info)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Color.canvas)
        .task { await load() }
    }

    private func load() async {
        let store = self.store
        let model = self.model
        if let sample = store.sample {
            mailboxes = sample.mailboxes[accountId] ?? []
            return
        }
        do {
            mailboxes = try await store.client.mailboxes(accountId: accountId).filter { !$0.isHidden }.sortedForDisplay()
        } catch {
            failure = model.failure(error) ?? String(localized: "Impossible de charger les dossiers.")
            mailboxes = []
        }
        // The other accounts' folders; one that cannot be read is left out rather than hold up the sheet.
        for account in store.accounts where account.id != accountId {
            guard let boxes = try? await store.mailboxes(accountId: account.id) else { continue }
            let shown = boxes.filter { !$0.isHidden }.sortedForDisplay()
            if !shown.isEmpty { others.append(OtherAccount(account: account, mailboxes: shown)) }
        }
    }
}

#Preview("Lecture") {
    NavigationStack {
        ReadView(
            summary: SampleData.preview.messages[0], conversation: [], scope: .all,
            onRead: { _, _ in }, onStar: { _, _ in }, onRemove: { _, _ in })
    }
    .previewEnvironment()
}

#Preview("Pièce jointe") {
    AttachmentRow(attachment: SampleData.preview.body.attachments[0], downloading: false) {}
        .padding()
        .background(Color.canvas)
}
