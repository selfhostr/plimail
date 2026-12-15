import PlimailKit
import SwiftUI
import UIKit

/// Whether the assistant is offered to this user: the web's rule (turned on in the settings and an account that
/// can run), read from the server. Nothing of the assistant shows until it says yes.
@MainActor @Observable
final class AIAvailability {
    static let shared = AIAvailability()

    private(set) var ready = false
    private(set) var translateTo = "fr"

    func refresh(client: PlimailClient) async {
        guard let settings = try? await client.aiSettings() else { return }
        ready = settings.isReady
        translateTo = settings.translateTo
    }

    func reset() { ready = false }
}

/// The assistant, pushed from Réglages: a conversation, with the option to let the model search the user's mail.
struct AIView: View {
    @Environment(MailStore.self) private var store

    @State private var turns: [AiChatTurn] = []
    @State private var found: [AiFoundMail] = []
    @State private var searches: [String] = []
    @State private var draft = ""
    @State private var searching = true
    @State private var running = false
    @State private var failure: String?
    @State private var task: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if turns.isEmpty {
                            Text("Posez une question, ou décrivez un mail à retrouver : l'assistant cherche dans votre boîte.")
                                .plimailFont(15)
                                .foregroundStyle(Color.ink2)
                                .padding(.top, 8)
                        }
                        ForEach(Array(turns.enumerated()), id: \.offset) { index, turn in
                            bubble(turn).id(index)
                        }
                        ForEach(searches, id: \.self) { query in
                            Label("Recherche : \(query)", systemImage: "magnifyingglass")
                                .plimailFont(13)
                                .foregroundStyle(Color.ink2)
                        }
                        if !found.isEmpty { foundList }
                        if let failure {
                            Text(failure)
                                .plimailFont(14)
                                .foregroundStyle(Color.warningInk)
                                .accessibilityIdentifier("aiError")
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(16)
                }
                .onChange(of: turns.last?.content) { proxy.scrollTo("end") }
                .onChange(of: found) { proxy.scrollTo("end") }
            }
            RowDivider()
            composer
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle("Assistant")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !turns.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Nouvelle conversation", systemImage: "square.and.pencil") { reset() }
                }
            }
        }
        .onDisappear { task?.cancel() }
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

    private var foundList: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(found.count == 1 ? "1 mail trouvé" : "\(found.count) mails trouvés")
                .plimailFont(13, weight: .semibold)
                .foregroundStyle(Color.ink2)
                .padding(.bottom, 6)
            ForEach(found) { mail in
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
        VStack(spacing: 8) {
            Toggle("Chercher dans mes mails", isOn: $searching)
                .plimailFont(14)
                .tint(Color.ink)
                .disabled(running)
            HStack(spacing: 8) {
                TextField("Votre demande", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .plimailFont(15)
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.lineStrong, lineWidth: 1))
                    .accessibilityIdentifier("aiInput")
                if running {
                    Button("Arrêter", systemImage: "stop.circle.fill") { task?.cancel() }
                        .labelStyle(.iconOnly)
                        .plimailFont(26)
                        .foregroundStyle(Color.ink)
                } else {
                    Button("Envoyer", systemImage: "arrow.up.circle.fill") { send() }
                        .labelStyle(.iconOnly)
                        .plimailFont(26)
                        .foregroundStyle(Color.ink)
                        .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("aiSend")
                }
            }
        }
        .padding(12)
        .background(Color.canvas)
    }

    private func reset() {
        task?.cancel()
        turns = []
        found = []
        searches = []
        failure = nil
        running = false
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !running else { return }
        draft = ""
        failure = nil
        found = []
        searches = []
        turns.append(AiChatTurn(role: .user, content: text))
        let sent = turns
        turns.append(AiChatTurn(role: .assistant, content: ""))
        running = true
        let client = store.client
        let search = searching
        task = Task {
            defer { running = false }
            do {
                for try await event in client.aiChat(turns: sent, search: search) {
                    switch event {
                    case .delta(let piece): turns[turns.count - 1].content += piece
                    case .search(let query): searches.append(query)
                    case .found(let list): found = list
                    case .result: break
                    }
                }
            } catch let error as AiFailure {
                failure = error.text
            } catch {
                failure = String(localized: "L'assistant n'a pas pu répondre. Vérifiez la connexion.")
            }
            if turns.last?.content.isEmpty == true { turns.removeLast() }
        }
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

    @State private var detent: PresentationDetent = .large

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
        // The answer is the content of the sheet: it opens at full height, never half hidden.
        .presentationDetents([.large], selection: $detent)
        .onAppear { if let autoRun, action == nil { run(autoRun) } }
        .onDisappear { task?.cancel() }
    }

    private var menu: some View {
        List {
            Section {
                row("Résumer", "text.alignleft", .summarize)
                row("Rédiger une réponse", "arrowshape.turn.up.left", .reply)
                row("Traduire", "character.bubble", .translate)
                row("Extraire les tâches", "checklist", .tasks)
                row("Ajouter à l'agenda", "calendar.badge.plus", .event)
            }
            Section("Poser une question sur ce mail") {
                HStack {
                    TextField("Votre question", text: $question)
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
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !running, !text.isEmpty || failure != nil { resultActions }
        }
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
/// shorten or change the tone. The result replaces the text only when the user asks for it.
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
                    row("Corriger", "checkmark.circle", .fix)
                    row("Reformuler", "arrow.triangle.2.circlepath", .improve)
                    row("Raccourcir", "arrow.down.right.and.arrow.up.left", .shorten)
                }
                Section("Changer le ton") {
                    row("Formel", "briefcase", .tone, tone: "formal")
                    row("Amical", "face.smiling", .tone, tone: "friendly")
                    row("Direct", "scope", .tone, tone: "direct")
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
