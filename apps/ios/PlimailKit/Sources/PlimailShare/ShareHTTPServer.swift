public import Foundation

#if canImport(FoundationNetworking)
public import FoundationNetworking
#endif

/// One request, its body from memory (`httpBody`) or from a file.
public protocol ShareTransport: Sendable {
    func send(_ request: URLRequest, file: URL?, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, Int)
}

/// The few chat calls a share needs, the same from the app and from the extension. The session is read for each request (the
/// app renews its token once a day) and goes in a header only, never in an address.
public struct ShareHTTPServer: ShareServer {
    let transport: any ShareTransport
    /// The account the share belongs to (ShareJob.owner): nothing is sent as somebody else.
    let owner: String
    let session: @Sendable () -> ShareSession?
    private let known = Known()

    /// The last session known to be the owner's.
    private final class Known: @unchecked Sendable {
        private let lock = NSLock()
        private var session: ShareSession?
        func keep(_ session: ShareSession) { lock.withLock { self.session = session } }
        /// Another one than the last: whose is it?
        func isNew(_ other: ShareSession) -> Bool { lock.withLock { session.map { $0 != other } ?? false } }
    }

    public init(
        owner: String, transport: any ShareTransport = ShareURLSession(), session: @escaping @Sendable () -> ShareSession?
    ) {
        self.owner = owner
        self.transport = transport
        self.session = session
    }

    /// Whether the account has a code now, as the server says. The app's own word may be old: the code can be set on the web.
    public enum Lock: Equatable, Sendable {
        case off, on
        /// The server refuses the session. To be treated as on.
        case signedOut
        /// No session here, no answer in time, an error, another account: to be treated as on.
        case unknown
    }

    public func lock(within seconds: Double = 4) async -> Lock {
        await withTaskGroup(of: Lock.self) { group in
            group.addTask { await self.askLock(seconds) }
            group.addTask {
                try? await Task.sleep(for: .seconds(seconds))
                return .unknown
            }
            let first = await group.next() ?? .unknown
            group.cancelAll()
            return first
        }
    }

    private func isOwner(_ userId: String, on session: ShareSession) -> Bool {
        guard ShareDirectory.owner(serverURL: session.server, userId: userId) == owner else { return false }
        known.keep(session)
        return true
    }

    /// A session that changed since the last request: the owner's, renewed, or somebody else's? Asked before anything is sent
    /// with it.
    private func isStillOwner(_ session: ShareSession) async throws(ShareServerError) -> Bool {
        struct Reply: Decodable {
            struct User: Decodable { var id: String }
            var user: User
        }
        guard known.isNew(session) else { return true }
        let reply: Reply?
        // No answer: the request it is asked for did not leave.
        do { reply = try await answer(to: "GET", ["auth", "me"], as: session) } catch { throw .offline }
        guard let reply else { return false }
        return isOwner(reply.user.id, on: session)
    }

    private func askLock(_ seconds: Double) async -> Lock {
        struct Reply: Decodable {
            struct User: Decodable { var id: String; var hasLockPin: Bool }
            var user: User
        }
        guard session() != nil else { return .unknown }
        let reply: Reply
        let used: ShareSession
        do { (reply, used) = try await callAsAnyone("GET", ["auth", "me"], timeout: seconds) } catch {
            return error == .signedOut ? .signedOut : .unknown
        }
        guard isOwner(reply.user.id, on: used) else { return .unknown }
        return reply.user.hasLockPin ? .on : .off
    }

    public func shareContext() async throws(ShareServerError) -> ShareContext {
        struct Me: Decodable {
            struct Org: Decodable {}
            struct Features: Decodable { var maxAttachmentBytes: Int? }
            var org: Org?
            var userId: String
            var features: Features?
        }
        struct List: Decodable {
            struct Row: Decodable { var id: String; var posts: Bool? }
            var conversations: [Row]
        }
        let (me, used): (Me, ShareSession) = try await callAsAnyone("GET", ["chat", "me"])
        guard isOwner(me.userId, on: used) else { throw .signedOut }
        guard me.org != nil else { return ShareContext(userId: me.userId, hasChat: false, maxFileBytes: 0) }
        let list: List = try await call("GET", ["chat", "conversations"])
        return ShareContext(
            userId: me.userId, hasChat: true, maxFileBytes: me.features?.maxAttachmentBytes ?? ShareLimits.defaultFileBytes,
            postsChannels: Set(list.conversations.filter { $0.posts == true }.map(\.id)))
    }

    public func shareOpenDirect(userId: String) async throws(ShareServerError) -> String {
        struct Reply: Decodable {
            struct Row: Decodable { var id: String }
            var conversation: Row
        }
        let reply: Reply = try await call("POST", ["chat", "directs"], json: ["userId": userId])
        return reply.conversation.id
    }

    public func shareUpload(
        conversationId: String, file: URL, name: String, contentType: String, progress: @escaping @Sendable (Double) -> Void
    ) async throws(ShareServerError) -> String {
        struct Reply: Decodable {
            struct Row: Decodable { var id: String }
            var attachment: Row
        }
        let plain = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
        let reply: Reply = try await call(
            "POST", ["chat", "conversations", conversationId, "attachments"], file: file,
            headers: ["Content-Type": contentType, "X-Filename": name.addingPercentEncoding(withAllowedCharacters: plain) ?? "file"],
            progress: progress)
        return reply.attachment.id
    }

    public func sharePost(
        conversationId: String, text: String, title: String?, attachmentIds: [String]
    ) async throws(ShareServerError) {
        struct Reply: Decodable {}
        var body: [String: any Sendable] = ["text": text]
        if let title { body["title"] = title }
        if !attachmentIds.isEmpty { body["attachmentIds"] = attachmentIds }
        let _: Reply = try await call("POST", ["chat", "conversations", conversationId, "messages"], json: body)
    }

    private struct Page: Decodable {
        struct Row: Decodable {
            struct File: Decodable { var id: String }
            var seq: String
            var authorId: String?
            var webhook: Bool?
            var webhookId: String?
            var botId: String?
            var text: String
            var attachments: [File]?
            var editedAt: String?
            var deletedAt: String?

            var seen: ShareSeen {
                let person = webhook != true && webhookId == nil && botId == nil
                return ShareSeen(
                    authorId: person ? authorId : nil, text: text, attachmentIds: (attachments ?? []).map(\.id),
                    isChanged: editedAt != nil || deletedAt != nil)
            }
        }
        var messages: [Row]
        var hasMore: Bool
    }

    private func page(_ conversationId: String, before: String?, limit: Int) async throws(ShareServerError) -> Page {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        return try await call("GET", ["chat", "conversations", conversationId, "messages"], query: query)
    }

    public func shareNewestSeq(conversationId: String) async throws(ShareServerError) -> String {
        try await page(conversationId, before: nil, limit: 1).messages.last?.seq ?? "0"
    }

    /// From the newest page back to `seq`.
    public func shareMessages(conversationId: String, after seq: String) async throws(ShareServerError) -> [ShareSeen]? {
        let mark = Int64(seq) ?? 0
        var found: [ShareSeen] = []
        var before: String?
        for _ in 0..<10 {
            let page = try await page(conversationId, before: before, limit: 100)
            let newer = page.messages.filter { (Int64($0.seq) ?? 0) > mark }
            found += newer.map(\.seen)
            guard page.hasMore, newer.count == page.messages.count, let first = page.messages.first else { return found }
            before = first.seq
        }
        return nil
    }

    /// As the owner only.
    private func call<T: Decodable>(
        _ method: String, _ path: [String], query: [URLQueryItem] = [], json: [String: any Sendable]? = nil, file: URL? = nil,
        headers: [String: String] = [:], progress: @escaping @Sendable (Double) -> Void = { _ in }
    ) async throws(ShareServerError) -> T {
        var tried: ShareSession?
        // A second time only when the app renewed the token in between: a 401 did nothing on the server.
        while let session = session(), session != tried {
            if let tried { known.keep(tried) }
            tried = session
            guard try await isStillOwner(session) else { throw .signedOut }
            if let value: T = try await answer(
                to: method, path, query: query, json: json, file: file, headers: headers, progress: progress, as: session)
            {
                known.keep(session)
                return value
            }
        }
        throw .signedOut
    }

    /// What says who is signed in, and the session that asked: the caller compares.
    private func callAsAnyone<T: Decodable>(
        _ method: String, _ path: [String], timeout: Double? = nil
    ) async throws(ShareServerError) -> (T, ShareSession) {
        var tried: ShareSession?
        while let session = session(), session != tried {
            tried = session
            if let value: T = try await answer(to: method, path, timeout: timeout, as: session) { return (value, session) }
        }
        throw .signedOut
    }

    /// One request; nil when the server refuses the session.
    private func answer<T: Decodable>(
        to method: String, _ path: [String], query: [URLQueryItem] = [], json: [String: any Sendable]? = nil, file: URL? = nil,
        headers: [String: String] = [:], timeout: Double? = nil, progress: @escaping @Sendable (Double) -> Void = { _ in },
        as session: ShareSession
    ) async throws(ShareServerError) -> T? {
        var url = session.server
        for part in ["api"] + path { url.appendPathComponent(part) }
        if !query.isEmpty, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            parts.queryItems = query
            url = parts.url ?? url
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = timeout ?? (file == nil ? 30 : 300)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if method != "GET" { request.setValue("Plimail", forHTTPHeaderField: "X-Requested-With") }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        request.setValue(session.value, forHTTPHeaderField: session.header)
        if let json {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: json)
        }
        let data: Data
        let status: Int
        do { (data, status) = try await transport.send(request, file: file, progress: progress) } catch {
            throw ShareServerError(error)
        }
        if status == 401 { return nil }
        guard (200..<300).contains(status) else { throw .status(status) }
        // Done, but the answer cannot be read: as good as lost.
        guard let value = try? JSONDecoder().decode(T.self, from: data) else { throw .lost }
        return value
    }
}

extension ShareServerError {
    /// What a failed request says: only an error that comes before anything is sent means that the server has nothing;
    /// every other one leaves the doubt.
    init(_ error: any Error) {
        let unsent: [URLError.Code] = [
            .notConnectedToInternet, .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .dataNotAllowed,
            .internationalRoamingOff, .callIsActive, .secureConnectionFailed, .serverCertificateUntrusted,
            .serverCertificateHasBadDate, .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot,
        ]
        self = (error as? URLError).map { unsent.contains($0.code) } == true ? .offline : .lost
    }
}

/// Over the network, in the foreground: nothing kept (no cookie, no cache), a file read from the disk as it goes, and no
/// redirection, which could take the session elsewhere.
public struct ShareURLSession: ShareTransport {
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        return URLSession(configuration: configuration)
    }()

    public init() {}

    public func send(
        _ request: URLRequest, file: URL?, progress: @escaping @Sendable (Double) -> Void
    ) async throws -> (Data, Int) {
        let delegate = Delegate(progress)
        let (data, response) =
            if let file {
                try await Self.session.upload(for: request, fromFile: file, delegate: delegate)
            } else {
                try await Self.session.data(for: request, delegate: delegate)
            }
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, http.statusCode)
    }

    private final class Delegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        let report: @Sendable (Double) -> Void
        init(_ report: @escaping @Sendable (Double) -> Void) { self.report = report }

        func urlSession(
            _ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
            totalBytesExpectedToSend: Int64
        ) {
            if totalBytesExpectedToSend > 0 { report(Double(totalBytesSent) / Double(totalBytesExpectedToSend)) }
        }

        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }
}
