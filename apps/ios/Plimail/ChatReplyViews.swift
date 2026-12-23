import PlimailKit
import SwiftUI

/// The message being answered, said above the field (specs/api/chat.md#replies). Kept while the send fails.
struct ChatReplyDraft: Equatable {
    let id: String
    let to: ChatShownReply
}

/// The small line above a reply: who is answered and the start of what they said. A tap goes to the original; without a
/// `seq` (an old quote whose original is not at hand) it is only said. VoiceOver reads « En réponse à X » once, as one
/// element, and leaves the pieces out.
struct ChatReplyLine: View {
    let reply: ChatShownReply
    let isMine: Bool
    let open: (ChatShownReply) -> Void

    var body: some View {
        if reply.seq != nil {
            Button { open(reply) } label: { content }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(reply.spoken)
                .accessibilityHint(String(localized: "Va au message d'origine"))
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("chatReplyLine")
        } else {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(reply.spoken)
                .accessibilityIdentifier("chatReplyLine")
        }
    }

    private var content: some View {
        HStack(spacing: 6) {
            Image(systemName: "arrowshape.turn.up.left").plimailFont(11, weight: .medium)
            Text(reply.authorName).plimailFont(12, weight: .semibold).lineLimit(1)
            if !reply.start.isEmpty {
                // What stands for an original without text (a note, a file, « Message supprimé ») is said in italics.
                Text(reply.start).plimailFont(12).italic(reply.excerpt.isEmpty || reply.deleted).lineLimit(1)
            }
        }
        .foregroundStyle(Color.ink2)
        .padding(.horizontal, 10)
        .frame(minHeight: 28)
        .background(Color.surface2.opacity(0.7), in: Capsule())
        .frame(maxWidth: 300, alignment: isMine ? .trailing : .leading)
        .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
        .contentShape(Rectangle())
    }
}

/// The bar above the field while an answer is written: the name, the start of the original, a cross to cancel.
struct ChatReplyBanner: View {
    let draft: ChatReplyDraft
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "arrowshape.turn.up.left").plimailFont(14).foregroundStyle(Color.ink2)
            VStack(alignment: .leading, spacing: 0) {
                Text("Réponse à \(draft.to.authorName)").plimailFont(13, weight: .semibold).foregroundStyle(Color.ink)
                    .lineLimit(1)
                if !draft.to.start.isEmpty {
                    Text(draft.to.start).plimailFont(12).foregroundStyle(Color.ink2).lineLimit(1)
                        .italic(draft.to.excerpt.isEmpty || draft.to.deleted)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(
                draft.to.start.isEmpty
                    ? String(localized: "Réponse à \(draft.to.authorName)")
                    : String(localized: "Réponse à \(draft.to.authorName) : \(draft.to.start)")
            )
            Spacer(minLength: 0)
            Button(action: cancel) {
                Image(systemName: "xmark").plimailFont(14, weight: .semibold).foregroundStyle(Color.ink2)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(String(localized: "Annuler la réponse"))
            .accessibilityIdentifier("chatReplyCancel")
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
        // A container: the cross keeps its own identifier.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chatReplyBanner")
    }
}
