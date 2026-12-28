import PlimailKit
import SwiftUI

/// The messages this phone keeps, closed before they were sent: each can be thrown away, and opened again when nothing covers
/// the app. Shown from `DoubtBar`, and by itself when there are too many.
struct KeptMessagesView: View {
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    var isCrowded = false
    var canReopen = false
    /// Asked first: the message is kept nowhere else.
    @State private var discarding: MailStore.ComposeRequest?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if isCrowded {
                        Text(LocalDraft.tooMany.text)
                            .plimailFont(15)
                            .foregroundStyle(Color.warningInk)
                            .padding(16)
                            .accessibilityIdentifier("tooManyKept")
                    }
                    ForEach(store.doubtful) { message in row(message) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle(LocalDraft.listTitle.text)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Fermer") { dismiss() }.accessibilityIdentifier("closeKept")
                }
            }
        }
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
        .presentationDetents([.medium, .large])
        .themedConfirmation(
            String(localized: "Abandonner ce message ?"),
            isPresented: Binding(get: { discarding != nil }, set: { if !$0 { discarding = nil } }), cancel: String(localized: "Garder")
        ) {
            guard let message = discarding else { return [] }
            return [
                MenuAction(title: String(localized: "Abandonner"), role: .destructive, identifier: "keptDiscardConfirm") {
                    store.forgetDoubtful(message)
                }
            ]
        }
    }

    private func row(_ message: MailStore.ComposeRequest) -> some View {
        HStack(spacing: 4) {
            VStack(alignment: .leading, spacing: 2) {
                Text(message.draft.subject.isEmpty ? String(localized: "(sans objet)") : message.draft.subject)
                    .plimailFont(15, weight: .medium).foregroundStyle(Color.ink).lineLimit(1)
                Text(message.failure ?? HeldSend.unknown.text)
                    .plimailFont(13).foregroundStyle(Color.ink2).lineLimit(3)
            }
            Spacer(minLength: 0)
            if canReopen {
                Button(HeldSend.reopen.text) {
                    dismiss()
                    // Once this sheet is gone: the composer cannot open over it.
                    store.openTakenBack(message)
                }
                .plimailFont(14, weight: .semibold)
                .foregroundStyle(Color.ink)
                .frame(minHeight: 44)
                .accessibilityIdentifier("keptReopen")
            }
            Button {
                discarding = message
            } label: {
                Image(systemName: "trash").plimailFont(15).foregroundStyle(Color.ink2)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Abandonner")
            .accessibilityIdentifier("keptDiscard")
        }
        .buttonStyle(.plain)
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .padding(.vertical, 8)
        .overlay(alignment: .bottom) { RowDivider() }
    }
}
