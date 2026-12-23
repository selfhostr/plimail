import Foundation
import PlimailKit

/// The « is typing » signal (specs/api/chat.md#typing): what this phone says of its user, and who the others are.
extension ChatStore {
    /// The user wrote in the message field of a conversation, or the reply field of a post. At most one frame every 4 s
    /// per target, only while the app is in front and the socket is open: nothing waits for a later reconnection. An
    /// older server drops the frame.
    func sayTyping(conversationId: String, parentId: String?) {
        guard let activity else { return }
        typingThrottle.attempt(key: ChatTyping.key(conversationId, parentId), now: typingClock()) {
            activity.sendNow(ChatTyping.frame(conversationId: conversationId, parentId: parentId))
        }
    }

    /// A `chat_typing` of someone else (the server never sends one to their own devices; the check is cheap).
    func handle(typing event: ChatTypingEvent) {
        guard event.userId != me?.userId else { return }
        typists.note(
            conversationId: event.conversationId, parentId: event.parentId, userId: event.userId, name: event.name,
            at: typingClock())
        scheduleTypingExpiry()
    }

    /// A message of its author takes them off the list of those typing, in the conversation or the post it went to.
    func messageEndsTyping(_ message: ChatMessage) {
        typists.messageArrived(conversationId: message.conversationId, parentId: message.parentId, authorId: message.authorId)
    }

    /// Who is typing there (the first to start first); expired entries are not shown even before the clean-up runs.
    func typing(_ conversationId: String, parentId: String? = nil) -> [ChatTypists.Typist] {
        typists.typists(conversationId: conversationId, parentId: parentId, at: typingClock())
    }

    func forgetTypists() {
        typingExpiry?.cancel()
        typingExpiry = nil
        if typists != ChatTypists() { typists.removeAll() }
        typingThrottle.reset()
    }

    /// Wakes up when the next person is due to go, so that the line goes without another event.
    private func scheduleTypingExpiry() {
        typingExpiry?.cancel()
        guard let due = typists.nextExpiry else { return }
        let wait = max(due.timeIntervalSince(typingClock()), 0) + 0.05
        typingExpiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self else { return }
            typists.prune(at: typingClock())
            scheduleTypingExpiry()
        }
    }
}
