import PhotosUI
import PlimailKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// the mobile mockup Compose: De, À (Cc, Cci on demand), Objet, the text, and the bar at the bottom
/// (attach a file, a photo, the options). Addresses become chips when a separator or Return is typed, with the
/// contacts suggested as you type. The body is sent as plain text, the original of a reply quoted after it.
/// The message is saved as a draft a few seconds after each change (not while files are attached, as on the
/// web), each save replacing the previous copy; sending deletes the saved copy once delivered. The phone keeps its own copy a
/// moment after each change, files included, and before each send (`LocalDraftStore`): it outlives the app and the network.
struct ComposeView: View {
    enum Field: Hashable {
        case to, cc, bcc, subject, body
    }

    /// The attachments of one message, at most: the server and most providers refuse more.
    static let maxAttachmentBytes = 25 << 20

    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    let draft: Draft
    /// The name of its copy on the phone.
    let keptId: String
    /// Back from a send: closing it asks, though nothing was typed since.
    let reopened: Bool
    @State private var fromId: String?
    /// The signature was removed from this message (the web's "Retirer la signature").
    @State private var signatureOff: Bool
    @State private var to: [String]
    @State private var cc: [String]
    @State private var bcc: [String]
    @State private var toText: String
    @State private var ccText: String
    @State private var bccText: String
    @State private var showsCopies: Bool
    @State private var subject: String
    @State private var text: String
    @State private var files: [OutgoingMessage.File]
    /// Files of the original a forward carries (the server attaches them), shown as chips that can be removed,
    /// and the inline images of the quote, which have no chip.
    @State private var forwarded: [ForwardedPart]
    /// The original as HTML, nil while it is not fetched or when the original has no HTML.
    @State private var quoteHtml: String?
    /// The files `forwarded` started with, to tell when one was removed.
    @State private var startingFiles: [ForwardedPart]
    @State private var quoteResolved: Bool
    @State private var resolvingQuote = false
    @State private var templates: [MailTemplate] = []
    @State private var highPriority: Bool
    @State private var readReceipt: Bool
    @State private var sending = false
    @State private var choosingTime = false
    @State private var showingScheduled = false
    /// The same for the send and for « Envoyer plus tard »: what is known of the last message handed to the server.
    @State private var sendKey: SendKey
    /// Asked when another version may have left already; `againAt` for « Envoyer plus tard ».
    @State private var confirmingAgain = false
    @State private var question: SendQuestion?
    @State private var againAt: Date?
    @State private var failure: String?
    @State private var importing = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var addingPhotos = false
    @State private var missed: MissedFiles
    /// Asked before the message goes without a missed file: `later` for « Envoyer plus tard ».
    @State private var confirmingMissed = false
    @State private var later = false
    @State private var assisting = false
    @State private var confirmingDiscard = false
    @State private var suggestions: [Contact] = []
    /// The copy on the server: the one the draft was opened from, then each save.
    @State private var saved: DraftPointer?
    /// What `saved` holds, to know whether there is anything new to save.
    @State private var savedContent: String?
    @State private var saving = false
    /// The last save failed because the server was not reached.
    @State private var unreached = false
    /// The phone has a copy.
    @State private var isKept = false
    /// Said once: the phone has no room for a copy.
    @State private var saidNoRoom = false
    /// Said once: too many messages are kept, with their list.
    @State private var saidTooMany = false
    @State private var showingKept = false
    /// The composer closes: what becomes of the copy is settled.
    @State private var closing = false
    @FocusState private var focus: Field?

    init(
        draft: Draft, files: [OutgoingMessage.File] = [], missed: MissedFiles = MissedFiles(), reopened: Bool = false,
        failure: String? = nil, sendKey: SendKey = SendKey(), keptId: String = UUID().uuidString, typed: [String] = ["", "", ""]
    ) {
        self.keptId = keptId
        _toText = State(initialValue: typed.first ?? "")
        _ccText = State(initialValue: typed.dropFirst().first ?? "")
        _bccText = State(initialValue: typed.dropFirst(2).first ?? "")
        self.draft = draft
        self.reopened = reopened
        _missed = State(initialValue: missed)
        _sendKey = State(initialValue: sendKey)
        _signatureOff = State(initialValue: draft.signatureOff)
        _highPriority = State(initialValue: draft.priority == .high)
        _readReceipt = State(initialValue: draft.readReceipt)
        _startingFiles = State(initialValue: draft.forwarded.filter { $0.contentId == nil })
        _failure = State(initialValue: failure ?? (draft.losesPictures ? Self.losesPictures : nil))
        _to = State(initialValue: draft.to)
        _cc = State(initialValue: draft.cc)
        _bcc = State(initialValue: draft.bcc)
        _showsCopies = State(initialValue: !draft.cc.isEmpty || !draft.bcc.isEmpty || typed.dropFirst().contains { !$0.isEmpty })
        _subject = State(initialValue: draft.subject)
        _text = State(initialValue: draft.body)
        _files = State(initialValue: files)
        _forwarded = State(initialValue: draft.forwarded)
        _quoteHtml = State(initialValue: draft.quotedBodyHtml)
        _quoteResolved = State(initialValue: draft.quoteResolved || draft.sourceId == nil || draft.kind == .new)
        _saved = State(initialValue: draft.saved)
    }

    /// Seconds without a change before the draft is saved.
    static let autosaveDelay = 3.0

    /// The screen and what follows it. Apart from `body`, whose chain of modifiers would be too long for the compiler.
    private var page: some View {
        VStack(spacing: 0) {
            header
            if let failure {
                ErrorText(message: failure)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
            }
            ScrollView { form }
            .scrollDismissesKeyboard(.interactively)
            toolbar
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationBackground(Color.canvas)
        .interactiveDismissDisabled(hasContent)
        .onAppear(perform: chooseSender)
        .task(id: suggestionQuery) { await suggest() }
        .task(id: content) { await autosave() }
        .task(id: keptState) { await keepSoon() }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active, !sending { Task { await keepNow() } }
        }
        // The accounts can come after the composer, at a launch.
        .onChange(of: store.identities) { chooseSender() }
        .task { await resolveQuote() }
        .task { await loadTemplates() }
    }

    var body: some View {
        page
        .onChange(of: focus) { previous, _ in
            // Leaving a recipient field turns what was typed into chips.
            if let previous { commit(previous) }
        }
        .onChange(of: photos) { _, items in
            Task { await addPhotos(items) }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            addFiles(result)
        }
        .sheet(isPresented: $assisting) {
            AIDraftSheet(client: store.client, draftText: text) { text = $0 }
        }
        .sheet(isPresented: $choosingTime) {
            SendLaterSheet { date in Task { await schedule(at: date) } }
        }
        .sheet(isPresented: $showingScheduled) { ScheduledMailsView() }
        .sheet(isPresented: $showingKept) { KeptMessagesView(isCrowded: true) }
        .themedConfirmation(
            String(localized: "Fermer ce message ?"), isPresented: $confirmingDiscard,
            cancel: String(localized: "Continuer l'écriture")
        ) {
            [
                MenuAction(title: String(localized: "Enregistrer le brouillon"), identifier: "saveDraftAndClose") {
                    Task { await saveAndClose() }
                },
                saved != nil
                    ? MenuAction(title: String(localized: "Supprimer le brouillon"), role: .destructive, identifier: "deleteDraftAndClose") {
                        Task { await deleteAndClose() }
                    }
                    : MenuAction(title: String(localized: "Abandonner"), role: .destructive, identifier: "discardAndClose") { abandon() },
            ]
        }
        .themedConfirmation(
            missed.question, isPresented: $confirmingMissed, cancel: String(localized: "Continuer l'écriture")
        ) {
            [
                MenuAction(title: String(localized: "Envoyer quand même"), identifier: "sendWithoutMissed") {
                    missed = MissedFiles()
                    if later { choosingTime = true } else { Task { await send() } }
                }
            ]
        }
        .themedConfirmation(
            question?.title.text, isPresented: $confirmingAgain, message: question?.detail?.text,
            cancel: String(localized: "Continuer l'écriture")
        ) { againActions }
    }

    /// The way to the scheduled mails when an earlier version is there, then sending this one all the same.
    private var againActions: [MenuAction] {
        guard let question else { return [] }
        let sendAgain = MenuAction(title: question.action.text, identifier: "sendAgain") {
            Task { if let againAt { await schedule(at: againAt, again: true) } else { await send(again: true) } }
        }
        guard question.showsScheduled else { return [sendAgain] }
        return [MenuAction(title: SendQuestion.seeScheduled.text, symbol: "clock", identifier: "seeScheduled") { showingScheduled = true }, sendAgain]
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 0) {
            fromRow
            RecipientField(
                label: String(localized: "À"), addresses: $to, text: $toText, focus: $focus, field: .to,
                identifier: "toField"
            ) {
                if !showsCopies {
                    Button("Cc, Cci") { showsCopies = true }
                        .plimailFont(15)
                        .foregroundStyle(Color.ink3)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("showCopiesButton")
                }
            }
            if showsCopies {
                RecipientField(
                    label: String(localized: "Cc"), addresses: $cc, text: $ccText, focus: $focus, field: .cc,
                    identifier: "ccField")
                RecipientField(
                    label: String(localized: "Cci"), addresses: $bcc, text: $bccText, focus: $focus,
                    field: .bcc, identifier: "bccField")
            }
            if !suggestions.isEmpty, focus == .to || focus == .cc || focus == .bcc {
                suggestionList.padding(.horizontal, 16)
            }
            subjectRow
            if !files.isEmpty || !forwardedChips.isEmpty { fileList.padding(.horizontal, 16) }
            VStack(alignment: .leading, spacing: 0) {
            TextField("", text: $text, prompt: Text("Votre message").foregroundStyle(Color.ink3), axis: .vertical)
                .plimailFont(16)
                .lineSpacing(5)
                .foregroundStyle(Color.inkBody)
                .lineLimit(10...)
                .focused($focus, equals: .body)
                .padding(.vertical, 16)
                .accessibilityLabel("Message")
                .accessibilityIdentifier("bodyField")
            signatureBlock
            if let quoted = draft.quotedBody {
                Text(quoted)
                    .plimailFont(14)
                    .foregroundStyle(Color.ink2)
                    .lineSpacing(3)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { Rectangle().fill(Color.lineStrong).frame(width: 2) }
                    .padding(.bottom, 24)
                    .accessibilityLabel("Message cité")
            }
            }
            .padding(.horizontal, 16)
        }
    }

    private var header: some View {
        // Always there: closing with something written offers to keep the draft.
        EditorHeader(
            close: { if hasContent { confirmingDiscard = true } else { dismiss() } },
            closeIdentifier: "cancelComposeButton", confirmSymbol: "arrow.up",
            confirmLabel: String(localized: "Envoyer"), confirmIdentifier: "sendButton", canConfirm: hasRecipient,
            busy: sending, confirm: { Task { await send() } }
        ) {
            VStack(spacing: 1) {
                EditorTitle(text: draft.inReplyTo == nil ? String(localized: "Nouveau message") : String(localized: "Réponse"))
                if saving || (saved != nil && savedContent == content) {
                    Text(saving ? String(localized: "Enregistrement…") : String(localized: "Brouillon enregistré"))
                        .plimailFont(12)
                        .foregroundStyle(Color.ink3)
                        .accessibilityIdentifier("draftStatus")
                }
            }
        }
    }

    private var fromRow: some View {
        HStack(spacing: 10) {
            Text("De").plimailFont(15).foregroundStyle(Color.ink3).frame(minWidth: 44, alignment: .leading)
            ThemedMenu(actions: {
                store.identities.map { identity in
                    MenuAction(
                        title: identity.name.isEmpty ? identity.email : identity.name,
                        subtitle: identity.name.isEmpty ? nil : identity.email,
                        dot: store.account(identity.accountId).flatMap { Color(accountHex: $0.color) },
                        checked: identity.id == sender?.id, identifier: "from-\(identity.email)"
                    ) { fromId = identity.id }
                }
            }) {
                HStack {
                    Text(sender?.email ?? "")
                        .plimailFont(15)
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    Spacer()
                    Image(systemName: "chevron.up.chevron.down").plimailFont(12).foregroundStyle(Color.ink2)
                }
                .frame(minHeight: 48)
                .contentShape(Rectangle())
            }
            .disabled(store.identities.count < 2)
            .accessibilityLabel("De : \(sender?.email ?? "")")
            .accessibilityIdentifier("fromMenu")
        }
        .padding(.horizontal, 16)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private var subjectRow: some View {
        HStack(spacing: 10) {
            Text("Objet").plimailFont(15).foregroundStyle(Color.ink3).frame(minWidth: 44, alignment: .leading)
            TextField("", text: $subject, prompt: Text("Objet du message").foregroundStyle(Color.ink3))
                .plimailFont(15)
                .foregroundStyle(Color.ink)
                .focused($focus, equals: .subject)
                .submitLabel(.next)
                .onSubmit { focus = .body }
                .accessibilityLabel("Objet")
                .accessibilityIdentifier("subjectField")
        }
        .frame(minHeight: 48)
        .padding(.horizontal, 16)
        // The whole row is the field: a tap beside the text still lands in it.
        .background(focus == .subject ? Color.surface : Color.clear)
        .contentShape(Rectangle())
        .onTapGesture { focus = .subject }
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private var suggestionList: some View {
        VStack(spacing: 0) {
            ForEach(suggestions) { contact in
                Button {
                    pick(contact)
                } label: {
                    HStack(spacing: 12) {
                        InitialAvatar(initial: contact.initial, size: 32)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(contact.name).plimailFont(15).foregroundStyle(Color.ink)
                            Text(contact.email ?? "").plimailFont(13).foregroundStyle(Color.ink2)
                        }
                        Spacer()
                    }
                    .frame(minHeight: 48)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.vertical, 4)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private var fileList: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(forwardedChips) { part in
                    HStack(spacing: 6) {
                        Image(systemName: "doc").plimailFont(13)
                        Text(part.filename ?? String(localized: "Pièce jointe")).plimailFont(13).lineLimit(1)
                        if let size = part.size {
                            Text(Int64(size).formatted(.byteCount(style: .file)))
                                .plimailFont(12).foregroundStyle(Color.ink2)
                        }
                        Button {
                            forwarded.removeAll { $0.id == part.id }
                        } label: {
                            Image(systemName: "xmark").plimailFont(11, weight: .semibold)
                                .frame(width: 32, height: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Retirer \(part.filename ?? String(localized: "Pièce jointe"))")
                    }
                    .foregroundStyle(Color.ink)
                    .padding(.leading, 10)
                    .frame(height: 32)
                    .background(Color.selected, in: Capsule())
                }
                ForEach(files) { file in
                    HStack(spacing: 6) {
                        Image(systemName: "doc").plimailFont(13)
                        Text(file.filename).plimailFont(13).lineLimit(1)
                        Text(Int64(file.data.count).formatted(.byteCount(style: .file)))
                            .plimailFont(12).foregroundStyle(Color.ink2)
                        Button {
                            files.removeAll { $0.id == file.id }
                        } label: {
                            Image(systemName: "xmark").plimailFont(11, weight: .semibold)
                                .frame(width: 32, height: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Retirer \(file.filename)")
                    }
                    .foregroundStyle(Color.ink)
                    .padding(.leading, 10)
                    .frame(height: 32)
                    .background(Color.selected, in: Capsule())
                }
            }
            .padding(.vertical, 8)
        }
    }

    /// The files of the original that go with the message: those that have a chip (an inline image does not).
    private var forwardedChips: [ForwardedPart] { forwarded.filter { $0.contentId == nil } }

    /// "Options": the two switches, ticked when on, sending later, then the templates to insert.
    private func optionSections() -> [MenuSection] {
        var sections = [
            MenuSection([
                MenuAction(
                    title: String(localized: "Priorité haute"), symbol: "exclamationmark", checked: highPriority,
                    identifier: "highPriorityOption"
                ) { highPriority.toggle() },
                MenuAction(
                    title: String(localized: "Demander un accusé de lecture"), symbol: "checkmark.message",
                    checked: readReceipt, identifier: "readReceiptOption"
                ) { readReceipt.toggle() },
                MenuAction(
                    title: String(localized: "Envoyer plus tard"), symbol: "clock", enabled: !sending && hasRecipient,
                    identifier: "sendLaterOption"
                ) {
                    if stopsForMissed(later: true) { return }
                    choosingTime = true
                },
            ])
        ]
        sections.append(
            MenuSection(
                String(localized: "Modèles"),
                templates.isEmpty
                    ? [MenuAction(title: String(localized: "Aucun modèle"), symbol: "doc.text", enabled: false) {}]
                    : templates.map { template in
                        MenuAction(title: template.name, symbol: "doc.text") { insert(template) }
                    }))
        return sections
    }

    private var toolbar: some View {
        HStack(spacing: 2) {
            ToolButton(symbol: "paperclip", label: String(localized: "Joindre un fichier")) { importing = true }
            PhotosPicker(selection: $photos, maxSelectionCount: 10, matching: .images) {
                Image(systemName: "camera").plimailFont(19)
                    .foregroundStyle(Color.inkSoft)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Photo")
            if AIAvailability.shared.ready {
                ToolButton(symbol: "sparkles", label: String(localized: "Assistant")) { assisting = true }
            }
            Spacer()
            ThemedMenu(sections: optionSections) {
                Image(systemName: "ellipsis").plimailFont(19)
                    .foregroundStyle(Color.inkSoft)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Options")
        }
        .padding(.horizontal, 10)
        .padding(.top, 8)
        .background(Color.surface.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { RowDivider() }
    }

    // MARK: State

    private var sender: SenderIdentity? {
        store.identities.first { $0.id == fromId } ?? store.identities.first
    }

    /// The signature the server will add under the text for the chosen sender: the alias's own, else the
    /// account's. nil for none, or when a resumed draft already holds it.
    private var signatureHtml: String? {
        guard !draft.bodyHasSignature, let sender else { return nil }
        return store.account(sender.accountId)?.signature(aliasId: sender.aliasId)
    }

    /// The server must not add a signature: the draft holds it, or it was removed here.
    private var suppressesSignature: Bool { draft.bodyHasSignature || (signatureOff && signatureHtml != nil) }

    @ViewBuilder
    private var signatureBlock: some View {
        if let html = signatureHtml {
            if signatureOff {
                Button { signatureOff = false } label: {
                    Text("Ajouter la signature").plimailFont(14).foregroundStyle(Color.ink)
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("addSignatureButton")
                .padding(.bottom, 8)
            } else {
                HStack(alignment: .top, spacing: 8) {
                    SignaturePreview(parts: MailSignature(id: "", name: "", html: html).parts)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel("Signature")
                    Button { signatureOff = true } label: {
                        Image(systemName: "xmark").plimailFont(12, weight: .semibold).foregroundStyle(Color.ink2)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Retirer la signature")
                    .accessibilityIdentifier("removeSignatureButton")
                }
                .padding(.bottom, 8)
            }
        }
    }

    private var hasRecipient: Bool {
        !(to + cc + bcc).isEmpty || !(toText + ccText + bccText).trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// Something the user would lose by closing.
    private var hasContent: Bool {
        reopened || to != draft.to || cc != draft.cc || subject != draft.subject || text != draft.body || !files.isEmpty
            || !(toText + ccText + bccText).isEmpty || bcc != draft.bcc || forwardedChips != startingFiles
    }

    /// Everything a draft saves, to tell when it changed.
    private var content: String {
        [fromId ?? "", to.joined(separator: ","), cc.joined(separator: ","), bcc.joined(separator: ","), subject, text,
         forwardedChips.map(\.id).joined(separator: ",")]
            .joined(separator: "\u{1F}")
    }

    /// What is being typed in the recipient field that has the focus.
    private var suggestionQuery: String {
        switch focus {
        case .to: toText
        case .cc: ccText
        case .bcc: bccText
        default: ""
        }
    }

    /// The account the draft names (a reply leaves from the account it arrived in), else the first.
    private func chooseSender() {
        let identities = store.identities
        guard fromId == nil, !identities.isEmpty else { return }
        if let account = draft.accountId {
            fromId = identities.first { $0.accountId == account && $0.aliasId == draft.aliasId }?.id
                ?? identities.first { $0.accountId == account }?.id
        }
        if fromId == nil { fromId = identities.first?.id }
    }

    // MARK: Actions

    private func commit(_ field: Field) {
        switch field {
        case .to: add(Recipients.split(toText), to: &to, clearing: &toText)
        case .cc: add(Recipients.split(ccText), to: &cc, clearing: &ccText)
        case .bcc: add(Recipients.split(bccText), to: &bcc, clearing: &bccText)
        default: break
        }
    }

    private func add(_ addresses: [String], to list: inout [String], clearing text: inout String) {
        for address in addresses where !list.contains(where: { $0.caseInsensitiveCompare(address) == .orderedSame }) {
            list.append(address)
        }
        text = ""
    }

    private func pick(_ contact: Contact) {
        guard let email = contact.email else { return }
        switch focus {
        case .cc: add([email], to: &cc, clearing: &ccText)
        case .bcc: add([email], to: &bcc, clearing: &bccText)
        default: add([email], to: &to, clearing: &toText)
        }
        suggestions = []
    }

    private func suggest() async {
        let store = self.store
        let query = suggestionQuery.trimmingCharacters(in: .whitespaces)
        guard query.count >= 2, store.sample == nil else {
            suggestions = []
            return
        }
        do {
            try await Task.sleep(for: .milliseconds(250))
            let found = try await store.client.contacts(query: query, limit: 6).contacts
            suggestions = found.filter { $0.email != nil }
        } catch {
            if !(error is CancellationError) { suggestions = [] }
        }
    }

    private func addFiles(_ result: Result<[URL], any Error>) {
        let urls: [URL]
        switch result {
        case .success(let picked):
            urls = picked
        case .failure(let error):
            if (error as? CocoaError)?.code != .userCancelled {
                missed.miss(nil)
                failure = String(localized: "Impossible d'ouvrir ce fichier.")
            }
            return
        }
        // Said after the loop: a file attached after an unreadable one clears `failure`.
        var unreadable: [String] = []
        var tooLarge = false
        for url in urls {
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            // Before it is read: a film of a few gigabytes would take all the memory iOS leaves the app.
            guard PickedFile.bytes(of: url) <= Self.maxAttachmentBytes else {
                tooLarge = true
                missed.miss(url.lastPathComponent)
                continue
            }
            guard let data = try? Data(contentsOf: url) else {
                unreadable.append(url.lastPathComponent)
                missed.miss(url.lastPathComponent)
                continue
            }
            let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            attach(OutgoingMessage.File(filename: url.lastPathComponent, contentType: type, data: data), named: url.lastPathComponent)
        }
        if tooLarge { failure = String(localized: "Les pièces jointes dépassent 25 Mo.") }
        if !unreadable.isEmpty {
            failure = String(localized: "Impossible de lire \(unreadable.joined(separator: ", ")).")
        }
    }

    private func addPhotos(_ items: [PhotosPickerItem]) async {
        guard !items.isEmpty else { return }
        addingPhotos = true
        defer { addingPhotos = false }
        // A photo kept in iCloud may not download: say so rather than let the message go without it.
        var lost = 0
        for item in items {
            guard let data = try? await item.loadTransferable(type: Data.self) else {
                lost += 1
                missed.miss(nil)
                continue
            }
            let type = item.supportedContentTypes.first
            let number = files.count + 1
            attach(
                OutgoingMessage.File(
                    filename: "Photo-\(number).\(type?.preferredFilenameExtension ?? "jpg")",
                    contentType: type?.preferredMIMEType ?? "image/jpeg", data: data), named: nil)
        }
        if lost > 0 {
            failure = lost == 1
                ? String(localized: "Une photo n'a pas pu être ajoutée.")
                : String(localized: "\(lost) photos n'ont pas pu être ajoutées.")
        }
        photos = []
    }

    /// Puts the template's text under what is written (the field has no caret to insert at).
    private func insert(_ template: MailTemplate) {
        let addition = template.text
        guard !addition.isEmpty else { return }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? addition : text + "\n\n" + addition
        focus = .body
    }

    private func loadTemplates() async {
        guard store.sample == nil else { return }
        // Without templates the menu says there are none: nothing is lost by a failed read.
        templates = (try? await store.client.replyTemplates()) ?? []
    }

    /// The original of a reply or a forward as HTML with its inline images and, for a forward, its files, as the
    /// web does with `mailSend.getQuote`. Until it is here the message cannot go: it would leave without them.
    private func resolveQuote() async {
        guard !quoteResolved, let id = draft.sourceId, let kind = draft.kind, store.sample == nil else { return }
        let store = self.store
        resolvingQuote = true
        defer { resolvingQuote = false }
        do {
            let quote = try await store.client.quote(messageId: id)
            var parts: [ForwardedPart] = []
            if let html = quote.html {
                parts = quote.inline.map {
                    ForwardedPart(messageId: id, part: $0.part, size: $0.size, contentId: $0.contentId)
                }
                quoteHtml = Draft.quoteHtml(header: draft.quoteHeader, original: html, forward: kind == .forward)
            }
            if kind == .forward {
                // Every file the reader lists, but the inline ones the quote shows.
                let shown = Set(parts.map(\.part))
                let body = try await store.client.body(messageId: id)
                parts += body.attachments.filter { !shown.contains($0.part) }.map {
                    ForwardedPart(messageId: id, part: $0.part, filename: $0.filename, size: $0.size)
                }
            }
            // Those the user had removed before the phone left the quote out of its copy.
            if let only = draft.onlyParts { parts.removeAll { $0.contentId == nil && !only.contains($0.id) } }
            forwarded = parts
            startingFiles = forwardedChips
            quoteResolved = true
        } catch {
            quoteHtml = nil
            forwarded = []
            // A forward that lost its files must say so; a reply only falls back to the text quote.
            if kind == .forward {
                failure = String(localized: "Les pièces jointes du message d'origine n'ont pas pu être chargées. Fermez et rouvrez pour réessayer.")
            } else {
                quoteResolved = true
            }
        }
    }

    /// `name`: as the user knows the file, nil for a photo.
    private func attach(_ file: OutgoingMessage.File, named name: String?) {
        let total = files.reduce(0) { $0 + $1.data.count } + file.data.count
        guard total <= Self.maxAttachmentBytes else {
            failure = String(localized: "Les pièces jointes dépassent 25 Mo.")
            missed.miss(name)
            return
        }
        failure = nil
        files.append(file)
        missed.attached(name)
    }

    /// What the composer holds, to open it again after a cancelled send.
    private var currentDraft: Draft {
        var next = draft
        next.to = to
        next.cc = cc
        next.bcc = bcc
        next.subject = subject
        next.body = text
        if let sender {
            next.accountId = sender.accountId
            next.aliasId = sender.aliasId
        }
        next.saved = saved
        next.forwarded = forwarded
        next.quotedBodyHtml = quoteHtml
        next.quoteResolved = quoteResolved
        next.priority = highPriority ? .high : .normal
        next.readReceipt = readReceipt
        next.signatureOff = signatureOff
        return next
    }

    /// The composer as it would be sent, without its files.
    private func outgoing(_ sender: SenderIdentity) -> OutgoingMessage {
        OutgoingMessage(
            from: sender, to: to + Recipients.split(toText), cc: cc + Recipients.split(ccText),
            bcc: bcc + Recipients.split(bccText), subject: subject, body: text, quotedBody: draft.quotedBody,
            inReplyTo: draft.inReplyTo, references: draft.references, bodyHasSignature: suppressesSignature)
    }

    /// A forward whose files are not here (yet) would be saved without them.
    private var lacksFiles: Bool { draft.kind == .forward && !quoteResolved }

    private static var losesPictures: String {
        String(localized: "Ce brouillon a des images dans son texte, que l'iPhone ne garde pas. Pour les garder, continuez-le sur le web.")
    }

    /// Not with files: every save would send them again. Nor in place of a draft whose pictures it would drop: only when asked.
    /// Nor one that may have left: the server's copy would know nothing of the doubt, and the phone has it.
    private var canAutosave: Bool {
        hasContent && !draft.losesPictures && files.isEmpty && forwardedChips.isEmpty && !lacksFiles && !sending && !sendKey.mayHaveLeft
    }

    private func autosave() async {
        guard canAutosave, savedContent != content, store.sample == nil else { return }
        do {
            try await Task.sleep(for: .seconds(Self.autosaveDelay))
        } catch {
            return
        }
        guard canAutosave else { return }
        _ = await saveDraft()
    }

    /// Saves now, replacing the previous copy. False when it failed (the reason is shown).
    private func saveDraft() async -> Bool {
        let store = self.store
        let model = self.model
        guard let sender else { return false }
        // One save at a time: a second one waits, so that it replaces the copy the first one made.
        while saving, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
        let snapshot = content
        guard savedContent != snapshot || saved == nil else { return true }
        saving = true
        unreached = false
        defer { saving = false }
        do {
            var message = outgoing(sender)
            message.forwarded = forwardedChips
            saved = try await store.client.saveDraft(message, replacing: saved)
            savedContent = snapshot
            store.mailChanged()
            return true
        } catch {
            unreached = PlimailClient.networkError(error) != nil
            failure = model.failure(error).map { String(localized: "Brouillon non enregistré : \($0)") }
            return false
        }
    }

    private func saveAndClose() async {
        let store = self.store
        if store.sample == nil {
            // The app saves no file in the server's drafts: the phone keeps the message whole.
            // So does it one that may have left: a server draft would forget the doubt, and send it again without a question.
            guard files.isEmpty, !lacksFiles, !sendKey.mayHaveLeft else { return await putAside() }
            guard await saveDraft() else {
                if unreached { await putAside() }
                return
            }
            if !sending { store.forgetKept(keptId) }
        }
        closing = true
        dismiss()
        store.show(String(localized: "Brouillon enregistré"))
    }

    /// Closes and leaves the message on the phone, offered at the top of the app. Under way, it is the send that says what it became.
    private func putAside() async {
        let store = self.store
        if !sending {
            closing = true
            let kept = await store.putAside(request)
            guard kept.isWhole else {
                closing = false
                failure = LocalDraft.noRoom.text
                return
            }
            if kept == .crowded {
                dismiss()
                return store.show(LocalDraft.tooMany.text, isError: true)
            }
        }
        dismiss()
        store.show(LocalDraft.putAside.text)
    }

    private func abandon() {
        if !sending { store.forgetKept(keptId) }
        closing = true
        dismiss()
    }

    // MARK: The phone's copy

    /// The message as it stands, to be opened again.
    private var request: MailStore.ComposeRequest {
        MailStore.ComposeRequest(
            draft: currentDraft, files: files, missed: missed, reopened: true, failure: failure, sendKey: sendKey, keptId: keptId,
            typed: [toText, ccText, bccText])
    }

    /// The server's draft holds all of it.
    private var isSaved: Bool { saved != nil && savedContent == content && files.isEmpty }

    /// Everything the phone's copy holds, to tell when it changed.
    private var keptState: String {
        [content, toText, ccText, bccText, files.map(\.id.uuidString).joined(separator: ","), String(missed.hashValue),
         "\(highPriority) \(readReceipt) \(signatureOff) \(quoteResolved) \(isSaved) \(saved?.uid ?? 0)"]
            .joined(separator: "\u{1E}")
    }

    private func keepSoon() async {
        guard store.sample == nil else { return }
        do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
        // A send writes its own.
        if !sending { await keepNow() }
    }

    private func keepNow() async {
        let store = self.store
        guard !closing, store.sample == nil else { return }
        guard hasContent else {
            if isKept { store.eraseKept(keptId) }
            isKept = false
            return
        }
        isKept = true
        let kept = await store.keep(request, isSaved: isSaved)
        if kept == .crowded, !saidTooMany, !closing {
            saidTooMany = true
            showingKept = true
        }
        guard !kept.isWhole, !saidNoRoom, !closing else { return }
        saidNoRoom = true
        if failure == nil { failure = LocalDraft.noRoom.text }
    }

    private func deleteAndClose() async {
        let store = self.store
        let model = self.model
        while saving, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
        if let saved, store.sample == nil {
            do {
                try await store.client.deleteDraft(saved)
                store.mailChanged()
            } catch {
                failure = model.failure(error).map { String(localized: "Brouillon non supprimé : \($0)") }
                return
            }
        }
        if !sending { store.forgetKept(keptId) }
        closing = true
        dismiss()
        store.show(String(localized: "Brouillon supprimé"))
    }

    private static var filesNotLoaded: String {
        String(localized: "Les pièces jointes du message d'origine ne sont pas chargées : fermez et rouvrez le message.")
    }

    /// Asks first when a file the user chose is not in the message.
    private func stopsForMissed(later: Bool) -> Bool {
        guard !missed.isEmpty else { return false }
        self.later = later
        confirmingMissed = true
        return true
    }

    /// The message as it stands, or nil (with `failure` set) when it cannot go yet.
    private func readyMessage() -> OutgoingMessage? {
        commit(.to)
        commit(.cc)
        commit(.bcc)
        failure = nil
        let all = to + cc + bcc
        guard !all.isEmpty else {
            failure = String(localized: "Ajoutez au moins un destinataire.")
            return nil
        }
        let invalid = all.filter { !Recipients.isValid($0) }
        guard invalid.isEmpty else {
            failure = String(localized: "Adresse non valide : \(invalid.joined(separator: ", "))")
            return nil
        }
        guard let sender else {
            failure = String(localized: "Aucun compte ne peut envoyer ce message.")
            return nil
        }
        guard !resolvingQuote else {
            failure = String(localized: "Le message d'origine se charge, réessayez dans un instant.")
            return nil
        }
        guard !addingPhotos else {
            failure = String(localized: "Les photos se chargent, réessayez dans un instant.")
            return nil
        }
        guard quoteResolved || store.sample != nil else {
            failure = Self.filesNotLoaded
            return nil
        }
        var message = OutgoingMessage(
            from: sender, to: to, cc: cc, bcc: bcc, subject: subject, body: text, quotedBody: draft.quotedBody,
            inReplyTo: draft.inReplyTo, references: draft.references, priority: highPriority ? .high : .normal, readReceipt: readReceipt,
            files: files)
        message.quotedBodyHtml = quoteHtml
        message.forwarded = forwarded
        return message
    }

    private func send(again: Bool = false) async {
        let store = self.store
        let model = self.model
        guard var message = readyMessage(), !stopsForMissed(later: false) else { return }
        if store.sample != nil {
            dismiss()
            return
        }
        sending = true
        defer { sending = false }
        // A save under way makes the copy that the send must delete: wait for its pointer.
        while saving, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
        message.draft = saved
        message.bodyHasSignature = suppressesSignature
        // The server holds it a little longer than the toast shows "Annuler", so that a late tap still stops it.
        message.undoSeconds = Int(MailStore.undoSeconds) + 2
        if !again, asksFirst(message, at: nil) { return }
        // The composer can be closed while the files are still on their way.
        let opened = store.compose?.id
        var reopen = MailStore.ComposeRequest(draft: currentDraft, files: files, reopened: true, keptId: keptId)
        let offline = store.isOffline
        let value = sendKey.key(for: message)
        let sent = sendKey
        // On the phone before it leaves, with its key and the doubt: an app killed from here on cannot send it twice.
        reopen.sendKey = sent
        await store.keep(reopen, mustReplace: true)
        do {
            let outcome = try await store.client.send(message, key: value, offline: offline)
            if case .held(let pendingId, _) = outcome {
                await store.keep(reopen, pendingId: pendingId)
            } else {
                store.forgetKept(keptId)
            }
            // Cancelled or refused for certain, it goes under a new key.
            reopen.sendKey = nil
            let again = reopen
            closing = true
            dismiss()
            store.mailChanged()
            switch outcome {
            case .sent(let rejected) where rejected.isEmpty:
                store.show(String(localized: "Message envoyé"))
            case .sent(let rejected):
                store.show(
                    String(localized: "Envoyé, mais refusé pour : \(rejected.joined(separator: ", "))"), isError: true)
            case .held(let pendingId, _):
                // The closure outlives this view: it holds the store, not the environment.
                store.show(
                    String(localized: "Message envoyé"),
                    undo: {
                        Task { await Self.cancel(pendingId, store: store, reopen: again) }
                    })
                Task { await store.watchSend(pendingId, held: .seconds(message.undoSeconds ?? 0), reopen: again, key: sent) }
            }
        } catch let refusal as SendFailure {
            guard store.compose?.id == opened else {
                var key = sent
                key.failed(refusal)
                return store.doubt(reopen, key: key, failure: refusal.textAfterClosing(later: false))
            }
            sendKey.failed(refusal)
            await keepNow()
            if !refusal.isAnotherMessage || !asksFirst(message, at: nil) { failure = refusal.text }
        } catch {
            failure = model.failure(error)
        }
    }

    /// Asks when another message than this one may have left already, `date` for « Envoyer plus tard ».
    private func asksFirst(_ message: OutgoingMessage, at date: Date?) -> Bool {
        guard let next = sendKey.question(before: message, at: date) else { return false }
        question = next
        againAt = date
        confirmingAgain = true
        return true
    }

    /// "Envoyer plus tard": the server keeps the message and sends it at `date`.
    private func schedule(at date: Date, again: Bool = false) async {
        let store = self.store
        let model = self.model
        guard var message = readyMessage() else { return }
        if store.sample != nil {
            dismiss()
            return
        }
        sending = true
        defer { sending = false }
        while saving, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
        message.draft = saved
        message.bodyHasSignature = suppressesSignature
        // « Dans 1 heure », once more after a lost answer, is the same time.
        let date = sendKey.sameChoice(date, for: message)
        if !again, asksFirst(message, at: date) { return }
        // As in `send`: the composer can be closed before the answer.
        let opened = store.compose?.id
        var reopen = MailStore.ComposeRequest(draft: currentDraft, files: files, reopened: true, keptId: keptId)
        let offline = store.isOffline
        let value = sendKey.key(for: message, at: date)
        let sent = sendKey
        reopen.sendKey = sent
        await store.keep(reopen, mustReplace: true)
        do {
            try await store.client.schedule(
                message, at: date, timeZone: TimeZone.current.identifier, clientKey: value, offline: offline)
            store.forgetKept(keptId)
            closing = true
            dismiss()
            store.mailChanged()
            store.show(String(localized: "Envoi programmé \(SendLaterLabel.text(for: date, format: store.preferences.timeFormat))"))
        } catch let refusal as SendFailure {
            guard store.compose?.id == opened else {
                var key = sent
                key.failed(refusal)
                return store.doubt(reopen, key: key, failure: refusal.textAfterClosing(later: true))
            }
            sendKey.failed(refusal)
            await keepNow()
            // An earlier version is there already: said as such, not as a failure to try again.
            if refusal.isAnotherMessage, asksFirst(message, at: date) { return }
            switch refusal.code {
            case "too_soon": failure = String(localized: "Choisissez une heure au moins une minute plus tard.")
            case "too_far": failure = String(localized: "Choisissez une date dans l'année qui vient.")
            case "too_many":
                failure = String(localized: "Vous avez déjà 100 envois programmés. Annulez-en avant d'en programmer un autre.")
            default: failure = refusal.scheduleText
            }
        } catch {
            failure = model.failure(error)
        }
    }

    private static func cancel(_ pendingId: String, store: MailStore, reopen: MailStore.ComposeRequest) async {
        do {
            if try await store.client.cancelSend(pendingId: pendingId) {
                store.show(String(localized: "Envoi annulé"))
                await store.keep(reopen)
                // Never in place of a message begun meanwhile.
                await store.bringBack(reopen)
            } else {
                store.show(String(localized: "Le message était déjà parti."), isError: true)
            }
        } catch {
            store.show(String(localized: "L'envoi n'a pas pu être annulé."), isError: true)
        }
    }
}

/// À, Cc or Cci: the addresses as chips, then the field for the next one.
private struct RecipientField<Accessory: View>: View {
    let label: String
    @Binding var addresses: [String]
    @Binding var text: String
    var focus: FocusState<ComposeView.Field?>.Binding
    let field: ComposeView.Field
    let identifier: String
    @ViewBuilder var accessory: Accessory

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(label)
                .plimailFont(15)
                .foregroundStyle(Color.ink3)
                .frame(minWidth: 44, alignment: .leading)
                .frame(minHeight: 48)
            FlowLayout(spacing: 6) {
                ForEach(addresses, id: \.self) { address in
                    Button {
                        addresses.removeAll { $0 == address }
                    } label: {
                        HStack(spacing: 4) {
                            Text(address).plimailFont(14).lineLimit(1)
                            Image(systemName: "xmark").plimailFont(9, weight: .bold).foregroundStyle(Color.ink2)
                        }
                        .foregroundStyle(Color.ink)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 30)
                        .background(Color.selected, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(address)
                    .accessibilityHint("Retire ce destinataire")
                }
                TextField("", text: $text, prompt: addresses.isEmpty && text.isEmpty
                    ? Text("Destinataires").foregroundStyle(Color.ink3) : nil)
                    .plimailFont(15)
                    .foregroundStyle(Color.ink)
                    .keyboardType(.emailAddress)
                    .textContentType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.next)
                    .focused(focus, equals: field)
                    .frame(minWidth: 160, minHeight: 44)
                    .onSubmit { commitTyped() }
                    .onChange(of: text) { _, new in
                        if new.contains(where: { ",; \n".contains($0) }) { commitTyped() }
                    }
                    .accessibilityLabel(label)
                    .accessibilityIdentifier(identifier)
            }
            .padding(.vertical, 2)
            accessory
        }
        .padding(.horizontal, 16)
        // The whole row is the field: a tap beside the chips still lands in it.
        .background(focus.wrappedValue == field ? Color.surface : Color.clear)
        .contentShape(Rectangle())
        .onTapGesture { focus.wrappedValue = field }
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private func commitTyped() {
        for address in Recipients.split(text)
        where !addresses.contains(where: { $0.caseInsensitiveCompare(address) == .orderedSame }) {
            addresses.append(address)
        }
        text = ""
    }
}

extension RecipientField where Accessory == EmptyView {
    init(
        label: String, addresses: Binding<[String]>, text: Binding<String>, focus: FocusState<ComposeView.Field?>.Binding,
        field: ComposeView.Field, identifier: String
    ) {
        self.init(
            label: label, addresses: addresses, text: text, focus: focus, field: field, identifier: identifier
        ) { EmptyView() }
    }
}

/// Lines of chips that wrap at the edge.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var line: CGFloat = 0
        var widest: CGFloat = 0
        for subview in subviews {
            let size = fitted(subview, width)
            if x > 0, x + size.width > width {
                x = 0
                y += line + spacing
                line = 0
            }
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: proposal.width ?? widest, height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var line: CGFloat = 0
        for subview in subviews {
            let size = fitted(subview, bounds.width)
            if x > bounds.minX, x + size.width > bounds.maxX {
                x = bounds.minX
                y += line + spacing
                line = 0
            }
            // The last view (the text field) takes the rest of its line.
            let isLast = subview == subviews.last
            let width = isLast ? max(size.width, bounds.maxX - x) : size.width
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: width, height: size.height))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }

    /// A view's own size, no wider than a line: a long address is cut short rather than drawn past the edge.
    private func fitted(_ subview: LayoutSubview, _ width: CGFloat) -> CGSize {
        let natural = subview.sizeThatFits(.unspecified)
        guard natural.width > width else { return natural }
        return subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
    }
}

/// The signature under the text as it will go out: its lines, and its images where they stand (the web's
/// preview). The server adds the signature itself on send and puts its images in the message; this only shows it.
private struct SignaturePreview: View {
    let parts: [SignaturePart]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                switch part {
                case .text(let text):
                    Text(text)
                        .plimailFont(14)
                        .foregroundStyle(Color.ink2)
                        .lineSpacing(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                case .image(let source, let alt, let width, let height):
                    SignatureImageView(source: source, alt: alt, width: width, height: height)
                }
            }
        }
    }
}

/// One image of the signature: an upload through the app's credential, a `data:` picture as is, an `https:` one
/// with an ephemeral session (no cookie, nothing kept). Its `width` and `height` attributes bound it, as in the
/// message; without them it goes at its own size, at most 300 points wide, never wider than the screen.
private struct SignatureImageView: View {
    @Environment(MailStore.self) private var store
    let source: SignatureImageSource
    let alt: String
    let width: Int?
    let height: Int?
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: maxWidth(image), maxHeight: height.map { CGFloat($0) }, alignment: .leading)
                    .accessibilityLabel(alt.isEmpty ? String(localized: "Image") : alt)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: source) { image = await load() }
    }

    private func maxWidth(_ image: UIImage) -> CGFloat {
        if let width { return CGFloat(width) }
        // Only a height given: the aspect ratio gives the width.
        if let height, image.size.height > 0 { return CGFloat(height) * image.size.width / image.size.height }
        return min(image.size.width, 300)
    }

    private func load() async -> UIImage? {
        switch source {
        case .data(let data):
            return UIImage(data: data)
        case .uploaded(let id):
            guard store.sample == nil, let data = try? await store.client.signatureImage(id: id) else { return nil }
            return UIImage(data: data)
        case .remote(let url):
            guard store.sample == nil else { return nil }
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            request.httpShouldHandleCookies = false
            let session = URLSession(configuration: .ephemeral)
            defer { session.finishTasksAndInvalidate() }
            guard let answer = try? await session.data(for: request),
                (answer.1 as? HTTPURLResponse)?.statusCode == 200, answer.0.count <= 6 << 20
            else { return nil }
            return UIImage(data: answer.0)
        }
    }
}

private struct ToolButton: View {
    let symbol: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).plimailFont(19)
                .foregroundStyle(Color.inkSoft)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(label)
    }
}

#Preview("Écrire") {
    ComposeView(
        draft: Draft(
            to: ["camille.rochat@example.org"], subject: "Re: Réunion de jeudi",
            body: "Bonjour Camille,\n\nC'est noté pour jeudi 14 h, salle 2. À jeudi !",
            quotedBody: "Le 3 déc. 2026, Camille Rochat a écrit :\n> Je vous propose de décaler à 14 h.",
            inReplyTo: "<m1@example.org>", accountId: "a1")
    )
    .previewEnvironment()
}
