public import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

#if !canImport(FoundationNetworking)
extension PlimailClient {
    /// The wss address of `/ws` on this server.
    static func liveURL(_ server: URL) -> URL? {
        guard var parts = URLComponents(url: server, resolvingAgainstBaseURL: false) else { return nil }
        parts.scheme = parts.scheme == "http" ? "ws" : "wss"
        parts.path = "/ws"
        parts.query = nil
        return parts.url
    }

    /// The server's live updates while the stream is being read: connects, reconnects with a growing wait (up to
    /// 30 s), pings every 25 s as the server expects, tells the server what the user does (`activity`), and ends when the reading task is cancelled. Authenticated
    /// as the REST calls are (device token or session cookie). Never throws: a refused or lost socket is a retry.
    public func liveEvents(activity: LiveActivity? = nil) -> AsyncStream<LiveEvent> {
        AsyncStream { continuation in
            let task = Task {
                var attempt = 0
                while !Task.isCancelled {
                    let opened = Date()
                    await self.listen(continuation, activity: activity)
                    if Task.isCancelled { break }
                    // A socket that stayed open a while was a good one: start the waits over.
                    attempt = Date().timeIntervalSince(opened) > 10 ? 0 : attempt + 1
                    try? await Task.sleep(for: .seconds(min(pow(2.0, Double(attempt)), 30)))
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// One socket, until it closes or the task is cancelled.
    private func listen(_ continuation: AsyncStream<LiveEvent>.Continuation, activity: LiveActivity?) async {
        guard let credential = store.load(), let url = Self.liveURL(serverURL) else { return }
        var request = URLRequest(url: url)
        switch credential {
        case .sessionCookie(let value): request.setValue("\(AuthMiddleware.sessionCookieName)=\(value)", forHTTPHeaderField: "Cookie")
        case .deviceToken(let token, _): request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        // Idle time allowed on the socket: the pings (25 s) and their answers keep it alive.
        let configuration = Self.urlSessionConfiguration()
        configuration.timeoutIntervalForRequest = 70
        let session = URLSession(configuration: configuration, delegate: NoForeignRedirects(), delegateQueue: nil)
        let socket = session.webSocketTask(with: request)
        socket.resume()
        let pinger = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(25))
                try? await socket.send(.string(#"{"type":"ping"}"#))
            }
        }
        // The activity frames go out one after the other, in the order they were made.
        let (frames, outbox) = AsyncStream<Data>.makeStream()
        let sender = Task {
            for await frame in frames { try? await socket.send(.string(String(decoding: frame, as: UTF8.self))) }
        }
        defer {
            activity?.detach()
            outbox.finish()
            sender.cancel()
            pinger.cancel()
            socket.cancel(with: .goingAway, reason: nil)
            session.invalidateAndCancel()
        }
        while !Task.isCancelled {
            do {
                let message = try await withTaskCancellationHandler {
                    try await socket.receive()
                } onCancel: {
                    socket.cancel(with: .goingAway, reason: nil)
                }
                let data: Data?
                switch message {
                case .string(let text): data = Data(text.utf8)
                case .data(let bytes): data = bytes
                @unknown default: data = nil
                }
                if let data, let event = LiveEvent.parse(data) {
                    // The server is told what the user does with the app as soon as it says `connected`.
                    if event == .connected {
                        activity?.attach { frame in outbox.yield(frame) }
                    }
                    continuation.yield(event)
                }
            } catch {
                if let event = LiveEvent.closed(code: socket.closeCode.rawValue, reason: socket.closeReason) {
                    continuation.yield(event)
                }
                return
            }
        }
    }
}
#endif
