import PlimailKit
import SwiftUI

/// How a save of the post editor went.
enum PostSaveResult {
    case saved
    /// The post changed since the editor opened it (`chat_edit_conflict`).
    case conflict
    case failed(String)
}

/// The editor of a post: its title (when the server names posts) and its content, one under the other, saved together.
/// What is typed stays while the request is made, and when it fails: the sheet does not close and says why. The rules
/// (what the fields start with, what goes to the server) are PlimailKit's `ChatPostEdit`.
///
/// The save carries the version the editor opened. When the post changed meanwhile the server refuses: the typed text
/// stays, the sheet says so and shows the post as it is now (`current`), and the next save replaces it (no check).
struct PostEditSheet: View {
    /// Sends the text, the title when renamed and the version opened (nil: replace what is there now).
    let save: (String, String?, ChatEditStamp?) async -> PostSaveResult
    /// The post as it is now, read again after a refusal.
    let current: () -> ChatPostDetail?
    private let start: ChatPostEdit.Draft
    @State private var conflict = false
    @State private var draft: ChatPostEdit.Draft
    @State private var problem: String?
    @State private var saving = false
    @State private var confirmingDiscard = false
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focus: Field?

    private enum Field { case title, content }

    init(
        detail: ChatPostDetail, current: @escaping () -> ChatPostDetail?,
        save: @escaping (String, String?, ChatEditStamp?) async -> PostSaveResult
    ) {
        let draft = ChatPostEdit.draft(for: detail)
        self.save = save
        self.current = current
        start = draft
        _draft = State(initialValue: draft)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if draft.canEditTitle {
                        TextField(
                            "", text: $draft.title, prompt: Text(ChatPostWords.titleField).foregroundStyle(Color.ink2))
                            .plimailFont(17, weight: .semibold)
                            .foregroundStyle(Color.ink)
                            .focused($focus, equals: .title)
                            .submitLabel(.next)
                            .onSubmit { focus = .content }
                            .onChange(of: draft.title) { _, value in
                                if value.count > ChatPostDraft.titleLimit { draft.title = String(value.prefix(ChatPostDraft.titleLimit)) }
                                problem = nil
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14))
                            .accessibilityLabel(ChatPostWords.titleField)
                            .accessibilityIdentifier("postEditTitle")
                    }
                    TextField("", text: $draft.text, prompt: Text(ChatPostEdit.content).foregroundStyle(Color.ink2), axis: .vertical)
                        .plimailFont(16)
                        .foregroundStyle(Color.ink)
                        .lineLimit(5...)
                        .focused($focus, equals: .content)
                        .onChange(of: draft.text) { problem = nil }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14))
                        .accessibilityLabel(ChatPostEdit.content)
                        .accessibilityIdentifier("postEditContent")
                    if let problem {
                        Text(problem).plimailFont(14).foregroundStyle(Color.warningInk)
                            .accessibilityIdentifier("postEditError")
                    }
                    if conflict, let now = current() {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("\(ChatPostEdit.current) \(now.post.editedLabel)")
                                .plimailFont(13, weight: .medium).foregroundStyle(Color.ink2)
                            Text(now.heading ?? now.post.title ?? "").plimailFont(15, weight: .semibold).foregroundStyle(Color.ink)
                            Text(now.post.text).plimailFont(15).foregroundStyle(Color.ink).textSelection(.enabled)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14))
                        .accessibilityIdentifier("postEditCurrent")
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle(ChatPostEdit.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Annuler")) { cancel() }.disabled(saving)
                        .accessibilityIdentifier("postEditCancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Enregistrer")) { Task { await submit() } }.disabled(saving)
                        .accessibilityIdentifier("postEditSave")
                }
            }
            // A swipe down must not throw away what was typed.
            .interactiveDismissDisabled(draft != start || saving)
            .themedConfirmation(
                String(localized: "Abandonner les modifications ?"), isPresented: $confirmingDiscard,
                cancel: String(localized: "Continuer l'écriture")
            ) {
                [MenuAction(title: String(localized: "Abandonner"), role: .destructive, identifier: "postEditDiscard") { dismiss() }]
            }
            .onAppear { focus = draft.canEditTitle ? .title : .content }
        }
    }

    /// Closes at once when nothing was changed; otherwise the typed text is only dropped on purpose.
    private func cancel() {
        if draft == start {
            dismiss()
        } else {
            focus = nil
            confirmingDiscard = true
        }
    }

    private func submit() async {
        switch ChatPostEdit.outcome(draft) {
        case .unchanged:
            dismiss()
        case .problem(let message):
            problem = message
        case .send(let text, let title):
            saving = true
            defer { saving = false }
            // After a refusal the user has seen the notice: a second save replaces what was written meanwhile (no check).
            switch await save(text, title, conflict ? nil : start.opened) {
            case .saved: dismiss()
            case .conflict:
                conflict = true
                problem = ChatPostEdit.conflict
            case .failed(let message): problem = message
            }
        }
    }
}
