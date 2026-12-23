import PlimailKit
import SwiftUI

/// « Claire est en train d'écrire », above the message field. The place is always there (a fixed height), so that
/// neither the list nor the field moves when someone starts or stops. A screen reader is told once per person, not at
/// every signal; the line itself is hidden from it.
struct ChatTypingLine: View {
    let conversationId: String
    /// The open post whose replies are written, nil for a conversation.
    var parentId: String?
    @Environment(MailStore.self) private var store
    @State private var announcer = TypingAnnouncer()
    /// Grows with the text size, so that the line is never cut nor drawn over the messages.
    @ScaledMetric(relativeTo: .body) private var height: CGFloat = 22

    private var typists: [ChatTypists.Typist] { store.chat.typing(conversationId, parentId: parentId) }

    var body: some View {
        let current = typists
        HStack(spacing: 6) {
            if let text = ChatTyping.sentence(current.map(\.name)) {
                TypingDots()
                Text(text)
                    .plimailFont(13)
                    .foregroundStyle(Color.ink2)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .frame(height: height)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
        .accessibilityIdentifier("chatTypingLine")
        .onChange(of: current.map(\.userId)) {
            let fresh = announcer.fresh(current, at: Date())
            guard let text = ChatTyping.sentence(fresh.map(\.name)) else { return }
            UIAccessibility.post(notification: .announcement, argument: text)
        }
    }
}

/// Three dots that rise one after the other; still with Reduce Motion.
struct TypingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            dots(at: nil)
        } else {
            TimelineView(.animation(minimumInterval: 0.15)) { timeline in
                dots(at: timeline.date.timeIntervalSinceReferenceDate)
            }
        }
    }

    private func dots(at time: TimeInterval?) -> some View {
        HStack(spacing: 3) {
            ForEach(0..<3, id: \.self) { index in
                Circle()
                    .fill(Color.ink2)
                    .frame(width: 5, height: 5)
                    .opacity(level(index, at: time))
            }
        }
        .accessibilityHidden(true)
    }

    /// Each dot is brighter in its turn, a cycle of 1.2 s.
    private func level(_ index: Int, at time: TimeInterval?) -> Double {
        guard let time else { return 0.7 }
        let phase = (time / 1.2 + Double(index) * -0.15).truncatingRemainder(dividingBy: 1)
        return 0.35 + 0.65 * abs(sin(phase * .pi))
    }
}
