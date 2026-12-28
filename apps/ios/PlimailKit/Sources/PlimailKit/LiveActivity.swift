public import Foundation

/// What the user does with the app, told to the server over the WebSocket (`{"type":"activity",...}`,
/// specs/ws.md#activity) so that a chat push is held back only while the user can see the message. The app sets the
/// state (`set`, `interact`); the socket gives a `sender` while it is open. Without the signal the server believes the
/// app is hidden and pushes anyway, which is harmless.
///
/// It sends the state: right away when the socket opens (`attach`, also after each reconnection), when the app goes to
/// the front or the back, when the conversation on screen changes, and at most every 30 s while the user interacts
/// with a visible app. A hidden app and an untouched one send nothing more.
public final class LiveActivity: @unchecked Sendable {
    /// What the server is told.
    public struct Signal: Equatable, Sendable {
        public var visible: Bool
        public var conversationId: String?

        public init(visible: Bool, conversationId: String? = nil) {
            self.visible = visible
            self.conversationId = conversationId
        }
    }

    /// The longest wait between two signals while the user interacts.
    public static let interval: TimeInterval = 30

    private let lock = NSLock()
    private var current: Signal
    private var lastSent: Date?
    private var sender: (@Sendable (Data) -> Void)?
    private let now: @Sendable () -> Date

    public init(visible: Bool = false, conversationId: String? = nil, now: @escaping @Sendable () -> Date = { Date() }) {
        current = Signal(visible: visible, conversationId: conversationId)
        self.now = now
    }

    public var signal: Signal { lock.withLock { current } }

    /// The frame for `signal`: `conversationId` is `null` outside a conversation.
    public static func frame(_ signal: Signal) -> Data {
        var object: [String: Any] = ["type": "activity", "visible": signal.visible]
        object["conversationId"] = signal.conversationId ?? NSNull()
        return (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
    }

    /// The app went to the front or the back, or the conversation on screen changed (nil: none). Sent at once when it
    /// differs from what the server knows.
    public func set(visible: Bool? = nil, conversationId: String?? = nil) {
        let send: (@Sendable (Data) -> Void, Data)? = lock.withLock {
            var next = current
            if let visible { next.visible = visible }
            if let conversationId { next.conversationId = conversationId }
            guard next != current else { return nil }
            current = next
            return transmit()
        }
        send.map { $0.0($0.1) }
    }

    /// The user touched the screen: tells the server again once 30 s have passed since the last signal, while visible.
    public func interact() {
        let send: (@Sendable (Data) -> Void, Data)? = lock.withLock {
            guard current.visible, sender != nil else { return nil }
            if let lastSent, now().timeIntervalSince(lastSent) < Self.interval { return nil }
            return transmit()
        }
        send.map { $0.0($0.1) }
    }

    /// The socket is open (`connected` arrived): from now on signals go through `sender`, and the state goes first.
    public func attach(_ sender: @escaping @Sendable (Data) -> Void) {
        let send: (@Sendable (Data) -> Void, Data)? = lock.withLock {
            self.sender = sender
            lastSent = nil
            return transmit()
        }
        send.map { $0.0($0.1) }
    }

    /// Sends `frame` now when the socket is open and the app is in front. False otherwise: nothing is kept for later.
    public func sendNow(_ frame: Data) -> Bool {
        let sender: (@Sendable (Data) -> Void)? = lock.withLock { current.visible ? self.sender : nil }
        guard let sender else { return false }
        sender(frame)
        return true
    }

    /// The socket is closed: nothing is sent until the next `attach`.
    public func detach() {
        lock.withLock { sender = nil }
    }

    /// Under the lock: marks the state as sent and returns what to send, nil without a socket.
    private func transmit() -> (@Sendable (Data) -> Void, Data)? {
        guard let sender else { return nil }
        lastSent = now()
        return (sender, Self.frame(current))
    }
}
