import PlimailKit
import SwiftUI
import UIKit

/// Whether the assistant is offered to this user: the web's rule (turned on in the settings and an account that
/// can run), read from the server. Nothing of the assistant shows until it says yes.
@MainActor @Observable
final class AIAvailability {
    static let shared = AIAvailability()

    private(set) var ready = false
    private(set) var translateTo = AppLanguage.current

    func refresh(client: PlimailClient) async {
        guard let settings = try? await client.aiSettings(), client.hasCredential else { return }
        ready = settings.isReady
        translateTo = settings.translateTo
    }

    func reset() { ready = false }
}

/// The conversation with the assistant: kept with the session, so that a sheet closed by a swipe opens again on it, and an answer
/// on its way comes in meanwhile. Never written down.
@MainActor @Observable
final class AIConversation {
    private(set) var turns: [AiChatTurn] = []
    private(set) var found: [AiFoundMail] = []
    private(set) var searches: [String] = []
    /// What the assistant read for the last answer, each once, and what it asks to look up.
    private(set) var reads: [AiRead] = []
    private(set) var ask: AiAsk?
    var draft = ""
    var searching = true
    private(set) var running = false
    private(set) var failure: String?
    @ObservationIgnored private var task: Task<Void, Never>?
    /// The question being answered: what still comes for an earlier one is left out.
    @ObservationIgnored private var round = 0

    func stop() { task?.cancel() }

    func reset() {
        task?.cancel()
        round += 1
        turns = []
        found = []
        searches = []
        reads = []
        ask = nil
        failure = nil
        running = false
    }

    func send(client: PlimailClient) {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !running else { return }
        draft = ""
        turns.append(AiChatTurn(role: .user, content: text))
        run(otherMails: false, client: client)
    }

    /// The last question again, other mails allowed this time.
    func allowOtherMails(client: PlimailClient) {
        guard !running else { return }
        if turns.last?.role == .assistant { turns.removeLast() }
        guard turns.last?.role == .user else { return }
        run(otherMails: true, client: client)
    }

    private func run(otherMails: Bool, client: PlimailClient) {
        failure = nil
        found = []
        searches = []
        reads = []
        ask = nil
        let sent = turns
        turns.append(AiChatTurn(role: .assistant, content: ""))
        running = true
        let search = searching
        round += 1
        let mine = round
        task = Task {
            defer { if round == mine { running = false } }
            do {
                for try await event in client.aiChat(turns: sent, search: search, otherMails: otherMails) {
                    guard round == mine else { return }
                    switch event {
                    case .delta(let piece): turns[turns.count - 1].content += piece
                    case .search(let query): searches.append(query)
                    case .found(let list): found = list
                    case .read(let read): if !reads.contains(read) { reads.append(read) }
                    case .ask(let wanted): ask = wanted
                    case .result: break
                    }
                }
            } catch let error as AiFailure {
                if round == mine { failure = error.text }
            } catch {
                if round == mine { failure = String(localized: "L'assistant n'a pas pu répondre. Vérifiez la connexion.") }
            }
            guard round == mine else { return }
            if turns.last?.content.isEmpty == true { turns.removeLast() }
        }
    }
}

/// The conversation in a sheet: half the screen to read beside the mail, all of it once the user writes or has written.
struct AssistantSheet: View {
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var detent: PresentationDetent = .medium

    var body: some View {
        NavigationStack {
            AIView(onTyping: { detent = .large })
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Fermer") { dismiss() } }
                }
        }
        .presentationDetents([.medium, .large], selection: $detent)
        .onAppear { if !store.assistant.turns.isEmpty { detent = .large } }
    }
}

/// A conversation with the assistant, with the option to let the model search the user's mail. Shown in `AssistantSheet`.
struct AIView: View {
    @Environment(MailStore.self) private var store

    /// Called when the question gets the keyboard.
    var onTyping: () -> Void = {}
    @FocusState private var typing: Bool

    private var talk: AIConversation { store.assistant }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if talk.turns.isEmpty {
                            Text("Posez une question, ou décrivez un mail à retrouver : l'assistant cherche dans votre boîte.")
                                .plimailFont(15)
                                .foregroundStyle(Color.ink2)
                                .padding(.top, 8)
                        }
                        ForEach(Array(talk.turns.enumerated()), id: \.offset) { index, turn in
                            bubble(turn).id(index)
                        }
                        if !talk.searches.isEmpty || !talk.reads.isEmpty { lookedUp }
                        if let ask = talk.ask, !talk.running { question(ask) }
                        if !talk.found.isEmpty { foundList }
                        if let failure = talk.failure {
                            Text(failure)
                                .plimailFont(14)
                                .foregroundStyle(Color.warningInk)
                                .accessibilityIdentifier("aiError")
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(16)
                }
                .onChange(of: talk.turns.last?.content) { proxy.scrollTo("end") }
                .onChange(of: talk.found) { proxy.scrollTo("end") }
                .onChange(of: talk.ask) { proxy.scrollTo("end") }
            }
            RowDivider()
            composer
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle("Assistant")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !talk.turns.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Nouvelle conversation", systemImage: "square.and.pencil") { talk.reset() }
                }
            }
        }
        .onChange(of: typing) { _, on in
            if on { onTyping() }
        }
    }

    private func bubble(_ turn: AiChatTurn) -> some View {
        let mine = turn.role == .user
        return Text(turn.content.isEmpty ? "…" : turn.content)
            .plimailFont(15)
            .foregroundStyle(mine ? Color.onPrimary : Color.inkBody)
            .textSelection(.enabled)
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(mine ? Color.primaryFill : Color.surface2, in: RoundedRectangle(cornerRadius: 14))
            .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
    }

    /// What was searched and read for the last answer.
    private var lookedUp: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(talk.searches.enumerated()), id: \.offset) { _, query in
                Label(AiLookupText.searched(query).text, systemImage: "magnifyingglass")
            }
            ForEach(talk.reads, id: \.self) { read in Label(read.text(days: Self.days), systemImage: read.symbol) }
        }
        .plimailFont(13)
        .foregroundStyle(Color.ink2)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(AiLookupText.reads.text)
        .accessibilityIdentifier("aiLookedUp")
    }

    /// The assistant wanted to look at other mails: the user says whether it may, for this question only.
    private func question(_ ask: AiAsk) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(ask.text.text)
                .plimailFont(14)
                .foregroundStyle(Color.ink2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("aiAsk")
            Button { talk.allowOtherMails(client: store.client) } label: {
                Label(AiLookupText.allow.text, systemImage: "magnifyingglass")
            }
            .buttonStyle(SecondaryButtonStyle())
            .accessibilityIdentifier("aiAllow")
        }
    }

    /// « 12 déc. », « 12 – 18 déc. ».
    private static func days(_ from: String, _ to: String) -> String {
        let day = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
        guard let first = try? day.parse(from), let last = try? day.parse(to), first <= last else { return from }
        let style = Date.FormatStyle(date: .omitted, time: .omitted, locale: .autoupdatingCurrent)
        if first == last { return first.formatted(style.day().month(.abbreviated)) }
        return (first..<last).formatted(Date.IntervalFormatStyle(locale: .autoupdatingCurrent).day().month(.abbreviated))
    }

    private var foundList: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(talk.found.count == 1 ? String(localized: "1 mail trouvé") : String(localized: "\(talk.found.count) mails trouvés"))
                .plimailFont(13, weight: .semibold)
                .foregroundStyle(Color.ink2)
                .padding(.bottom, 6)
            ForEach(talk.found) { mail in
                VStack(alignment: .leading, spacing: 2) {
                    Text(mail.fromName ?? mail.fromEmail ?? String(localized: "(expéditeur inconnu)"))
                        .plimailFont(13, weight: .semibold)
                        .foregroundStyle(Color.ink)
                    Text(mail.subject ?? String(localized: "(sans objet)"))
                        .plimailFont(14)
                        .foregroundStyle(Color.inkBody)
                    if let snippet = mail.snippet, !snippet.isEmpty {
                        Text(snippet).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 8)
                RowDivider()
            }
        }
    }

    private var composer: some View {
        @Bindable var talk = store.assistant
        return VStack(spacing: 8) {
            Toggle("Chercher dans mes mails", isOn: $talk.searching)
                .plimailFont(14)
                .tint(Color.ink)
                .disabled(talk.running)
            HStack(spacing: 8) {
                TextField("Votre demande", text: $talk.draft, axis: .vertical)
                    .lineLimit(1...4)
                    .plimailFont(15)
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.lineStrong, lineWidth: 1))
                    .focused($typing)
                    .accessibilityIdentifier("aiInput")
                if talk.running {
                    Button("Arrêter", systemImage: "stop.circle.fill") { talk.stop() }
                        .labelStyle(.iconOnly)
                        .plimailFont(26)
                        .foregroundStyle(Color.ink)
                } else {
                    Button("Envoyer", systemImage: "arrow.up.circle.fill") { talk.send(client: store.client) }
                        .labelStyle(.iconOnly)
                        .plimailFont(26)
                        .foregroundStyle(Color.ink)
                        .disabled(talk.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("aiSend")
                }
            }
        }
        .padding(12)
        .background(Color.canvas)
    }
}

/// The actions of the assistant on the message open in the reader.
struct AIMailSheet: View {
    @Environment(\.dismiss) private var dismiss

    let client: PlimailClient
    let messageId: String
    /// An action started as soon as the sheet opens ("Résumé" of the reader).
    var autoRun: AiAction?
    /// "Rédiger une réponse" is done: open the composer on a reply holding this text.
    let onReply: (String) -> Void

    @State private var action: AiAction?
    @State private var text = ""
    @State private var result: AiRunResult?
    @State private var running = false
    @State private var failure: String?
    @State private var question = ""
    @State private var task: Task<Void, Never>?

    /// Half the screen beside the mail, all of it once the user writes or the answer does not fit.
    @State private var detent: PresentationDetent = .medium
    /// Grown once for this answer: a sheet the user made small again stays so.
    @State private var hasGrown = false
    @State private var pageHeight: CGFloat = 0
    @FocusState private var asking: Bool

    var body: some View {
        NavigationStack {
            Group {
                if action == nil { menu } else { resultPage }
            }
            .background(Color.canvas)
            .navigationTitle("Assistant")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("OK") { dismiss() } }
                if action != nil, autoRun == nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Actions", systemImage: "chevron.left") { backToMenu() }
                    }
                }
            }
        }
        .presentationDetents([.medium, .large], selection: $detent)
        .onChange(of: asking) { _, writing in if writing { detent = .large } }
        .onAppear { if let autoRun, action == nil { run(autoRun) } }
        .onDisappear { task?.cancel() }
    }

    private var menu: some View {
        List {
            Section {
                row(String(localized: "Résumer"), "text.alignleft", .summarize)
                row(String(localized: "Rédiger une réponse"), "arrowshape.turn.up.left", .reply)
                row(String(localized: "Traduire"), "character.bubble", .translate)
                row(String(localized: "Extraire les tâches"), "checklist", .tasks)
                row(String(localized: "Ajouter à l'agenda"), "calendar.badge.plus", .event)
            }
            Section("Poser une question sur ce mail") {
                HStack {
                    TextField("Votre question", text: $question)
                        .focused($asking)
                        .submitLabel(.send)
                        .onSubmit(ask)
                    Button("Envoyer", systemImage: "arrow.up.circle.fill", action: ask)
                        .labelStyle(.iconOnly)
                        .disabled(running || question.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }

    private func backToMenu() {
        task?.cancel()
        running = false
        action = nil
        text = ""
        result = nil
        failure = nil
    }

    /// The answer alone, in a scrolling page: readable text first, the buttons in a bar that never covers it.
    private var resultPage: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if running && text.isEmpty {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text("L'assistant réfléchit…").plimailFont(15).foregroundStyle(Color.ink2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !text.isEmpty {
                    Text(text)
                        .font(.system(size: 17))
                        .lineSpacing(5)
                        .foregroundStyle(Color.ink)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("aiResult")
                    if running { ProgressView().controlSize(.small) }
                }
                structured
                if let failure {
                    Text(failure)
                        .font(.system(size: 16))
                        .foregroundStyle(Color.warningInk)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(16)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { growIfNeeded($0) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { pageHeight = $0 }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !running, !text.isEmpty || failure != nil { resultActions }
        }
    }

    /// The answer is the content of the sheet: never half hidden.
    private func growIfNeeded(_ height: CGFloat) {
        // The bar of buttons, once the answer is there, covers the bottom of the page.
        guard !hasGrown, pageHeight > 0, height > pageHeight - 64 else { return }
        hasGrown = true
        detent = .large
    }

    private var resultActions: some View {
        HStack(spacing: 10) {
            if !text.isEmpty {
                Button { UIPasteboard.general.string = text } label: { Label("Copier", systemImage: "doc.on.doc") }
            }
            if action == .reply, !text.isEmpty {
                Button { onReply(text) } label: { Label("Ouvrir dans l'éditeur", systemImage: "square.and.pencil") }
            }
            if let action, action != .ask {
                Button { run(action) } label: { Label("Recommencer", systemImage: "arrow.clockwise") }
            }
        }
        .labelStyle(.titleAndIcon)
        .buttonStyle(.bordered)
        .tint(Color.ink)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.surface2)
    }

    @ViewBuilder private var structured: some View {
        if let result {
            ForEach(result.tasks, id: \.self) { item in
                VStack(alignment: .leading, spacing: 2) {
                    Label(item.summary, systemImage: "checkmark.circle").font(.system(size: 16))
                    if let due = item.due { Text("Pour le \(due)").plimailFont(13).foregroundStyle(Color.ink2) }
                }
            }
            if action == .tasks, result.tasks.isEmpty { Text("Aucune tâche trouvée dans ce mail.") }
            if let event = result.event {
                VStack(alignment: .leading, spacing: 2) {
                    Label(event.summary, systemImage: "calendar").font(.system(size: 16))
                    Text("\(event.start) → \(event.end)").plimailFont(13).foregroundStyle(Color.ink2)
                    if let place = event.location { Text(place).plimailFont(13).foregroundStyle(Color.ink2) }
                }
            } else if action == .event {
                Text("Ce mail ne mentionne aucun rendez-vous.")
            }
        }
    }

    private func row(_ title: String, _ symbol: String, _ kind: AiAction) -> some View {
        Button { run(kind) } label: { Label(title, systemImage: symbol).foregroundStyle(Color.ink) }
            .disabled(running)
    }

    private func ask() {
        let prompt = question.trimmingCharacters(in: .whitespaces)
        guard !prompt.isEmpty, !running else { return }
        run(.ask, prompt: prompt)
    }

    private func run(_ kind: AiAction, prompt: String? = nil) {
        task?.cancel()
        action = kind
        text = ""
        result = nil
        failure = nil
        hasGrown = false
        running = true
        let client = client
        let id = messageId
        let language = AIAvailability.shared.translateTo
        let zone = TimeZone.current.identifier
        task = Task {
            defer { running = false }
            do {
                let stream = client.aiRun(
                    action: kind, messageId: id, prompt: prompt,
                    language: kind == .translate ? language : nil,
                    timeZone: kind == .tasks || kind == .event ? zone : nil)
                for try await event in stream {
                    switch event {
                    case .delta(let piece): text += piece
                    case .result(let final):
                        text = final.text
                        result = final
                    default: break
                    }
                }
            } catch let error as AiFailure {
                failure = error.text
            } catch {
                failure = String(localized: "L'assistant n'a pas pu répondre. Vérifiez la connexion.")
            }
        }
    }
}

/// The actions of the assistant on the text being written in the composer (`ai.run` write actions): correct, rephrase,
/// or shorten. The result replaces the text only when the user asks for it.
struct AIDraftSheet: View {
    @Environment(\.dismiss) private var dismiss

    let client: PlimailClient
    let draftText: String
    let onApply: (String) -> Void

    @State private var action: AiAction?
    @State private var text = ""
    @State private var running = false
    @State private var failure: String?
    @State private var task: Task<Void, Never>?

    private var empty: Bool { draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        NavigationStack {
            List {
                if empty {
                    Section { Text("Écrivez d'abord quelques mots : l'assistant travaille sur le texte du message.") }
                }
                Section {
                    row(String(localized: "Corriger"), "checkmark.circle", .fix)
                    row(String(localized: "Reformuler"), "arrow.triangle.2.circlepath", .improve)
                    row(String(localized: "Raccourcir"), "arrow.down.right.and.arrow.up.left", .shorten)
                }
                if action != nil { answer }
            }
            .navigationTitle("Assistant")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("OK") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
        .onDisappear { task?.cancel() }
    }

    private func row(_ title: String, _ symbol: String, _ kind: AiAction, tone: String? = nil) -> some View {
        Button { run(kind, tone: tone) } label: { Label(title, systemImage: symbol).foregroundStyle(Color.ink) }
            .disabled(running || empty)
    }

    @ViewBuilder private var answer: some View {
        Section {
            if running && text.isEmpty { ProgressView() }
            if !text.isEmpty { Text(text).textSelection(.enabled) }
            if let failure { Text(failure).foregroundStyle(Color.warningInk) }
        }
        if !running, !text.isEmpty {
            Section {
                Button("Remplacer mon texte", systemImage: "arrow.uturn.left.circle") {
                    onApply(text)
                    dismiss()
                }
                Button("Copier", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
            }
        }
    }

    private func run(_ kind: AiAction, tone: String?) {
        task?.cancel()
        action = kind
        text = ""
        failure = nil
        running = true
        let client = client
        let source = draftText
        task = Task {
            defer { running = false }
            do {
                let stream = client.aiRun(action: kind, text: source, tone: tone)
                for try await event in stream {
                    switch event {
                    case .delta(let piece): text += piece
                    case .result(let final): text = final.text
                    default: break
                    }
                }
            } catch let error as AiFailure {
                failure = error.text
            } catch {
                failure = String(localized: "L'assistant n'a pas pu répondre. Vérifiez la connexion.")
            }
        }
    }
}
