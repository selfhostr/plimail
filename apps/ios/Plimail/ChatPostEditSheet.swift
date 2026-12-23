import PlimailKit
import SwiftUI

/// The editor of a post: its title (when the server names posts) and its content, one under the other, saved together.
/// What is typed stays while the request is made, and when it fails: the sheet does not close and says why. The rules
/// (what the fields start with, what goes to the server) are PlimailKit's `ChatPostEdit`.
struct PostEditSheet: View {
    /// Sends the text and, when renamed, the title; returns what to tell the user when it failed, nil when it went.
    let save: (String, String?) async -> String?
    private let start: ChatPostEdit.Draft
    @State private var draft: ChatPostEdit.Draft
    @State private var problem: String?
    @State private var saving = false
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focus: Field?

    private enum Field { case title, content }

    init(detail: ChatPostDetail, save: @escaping (String, String?) async -> String?) {
        let draft = ChatPostEdit.draft(for: detail)
        self.save = save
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
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle(ChatPostEdit.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Annuler")) { dismiss() }.disabled(saving)
                        .accessibilityIdentifier("postEditCancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Enregistrer")) { Task { await submit() } }.disabled(saving)
                        .accessibilityIdentifier("postEditSave")
                }
            }
            // A swipe down must not throw away what was typed.
            .interactiveDismissDisabled(draft != start || saving)
            .onAppear { focus = draft.canEditTitle ? .title : .content }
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
            if let failure = await save(text, title) { problem = failure } else { dismiss() }
        }
    }
}
