import PlimailKit
import SwiftUI

/// An event whose move from one account to another did not end (`KeptMoves`): where it is, and its form again when it is in no
/// calendar, or may be in none.
struct MovesBar: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    /// Asked first: it is kept nowhere else.
    @State private var discarding: KeptMove?
    @State private var opening = false

    var body: some View {
        if let moves = store.moves, let move = moves.notices.first {
            HStack(spacing: 4) {
                VStack(alignment: .leading, spacing: 2) {
                    // The text of one that did not move names it.
                    if move.notice != .stillThere {
                        Text(move.title).plimailFont(14, weight: .semibold).foregroundStyle(Color.ink).lineLimit(1)
                    }
                    Text(move.text ?? "")
                        .plimailFont(13).foregroundStyle(Color.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                if move.notice != .stillThere {
                    Button(KeptMove.reopen.text) { Task { await reopen(move) } }
                        .plimailFont(14, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .frame(minHeight: 44)
                        .disabled(opening)
                        .accessibilityIdentifier("movesBarReopen")
                }
                Button {
                    if move.notice == .stillThere { Task { await moves.dismiss(move) } } else { discarding = move }
                } label: {
                    Image(systemName: "xmark").plimailFont(15).foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(move.notice == .stillThere ? String(localized: "Fermer") : KeptMove.discard.text)
                .accessibilityIdentifier("movesBarClose")
            }
            .buttonStyle(.plain)
            .padding(.leading, 16)
            .padding(.trailing, 4)
            .padding(.vertical, 4)
            .background(Color.warning.opacity(0.18))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("movesBar")
            .themedConfirmation(
                discarding?.discardText, isPresented: Binding(get: { discarding != nil }, set: { if !$0 { discarding = nil } }),
                cancel: String(localized: "Garder")
            ) {
                guard let move = discarding else { return [] }
                return [
                    MenuAction(title: KeptMove.discard.text, role: .destructive, identifier: "movesBarDiscard") {
                        Task { await moves.dismiss(move) }
                    }
                ]
            }
        }
    }

    /// The form needs the calendars that can take it.
    private func reopen(_ move: KeptMove) async {
        opening = true
        defer { opening = false }
        do {
            let calendars = try await store.client.calendars().filter { !$0.readOnly }
            guard !model.locked else { return }
            store.reopenedMove = MailStore.ReopenedMove(move: move, calendars: calendars)
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }
}
