public import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// The assistant (`ai.getSettings`, `ai.run`, `ai.chat`, specs/api/ai.md). Not part of the generated client:
// `ai.run` and `ai.chat` answer `text/event-stream`, which it does not read, so the calls are made here with the
// credential put on the request, as `senderFavicon` does.

/// One of the providers a user may connect their own account to.
public struct AiProviderInfo: Sendable, Hashable, Decodable {
    public var id: String
    public var label: String
    public var local: Bool
    public var needsKey: Bool
    public var needsBaseUrl: Bool
    public var defaultModel: String?
}

/// The user's assistant settings (`GET /api/ai/settings`).
public struct AiSettings: Sendable, Hashable, Decodable {
    public struct Instance: Sendable, Hashable, Decodable {
        public var provider: String
        public var label: String
        public var model: String
        public var local: Bool
    }

    public var enabled: Bool
    /// `instance` or `personal`.
    public var source: String
    public var instance: Instance?
    public var provider: String?
    public var model: String?
    public var baseUrl: String?
    public var hasKey: Bool
    public var translateTo: String
    public var providers: [AiProviderInfo]

    /// The web's rule (`enabled` and `isConfigured`): turned on, and an account that can run.
    public var isReady: Bool {
        guard enabled else { return false }
        if source == "instance" { return instance != nil }
        guard let p = providers.first(where: { $0.id == provider }) else { return false }
        if p.needsBaseUrl && (baseUrl ?? "").isEmpty { return false }
        if p.needsKey && !hasKey { return false }
        return !(model ?? p.defaultModel ?? "").isEmpty
    }
}

/// What the actions of a mail open in the reader are called on the server.
public enum AiAction: String, Sendable, CaseIterable {
    case ask, summarize, reply, translate, tasks, event
    /// The write actions: they take the text itself (`ai.run` `text`), not a message.
    case improve, shorten, fix, tone
}

public struct AiTask: Sendable, Hashable {
    public var summary: String
    public var description: String?
    public var due: String?
}

public struct AiEventProposal: Sendable, Hashable {
    public var summary: String
    public var start: String
    public var end: String
    public var allDay: Bool
    public var location: String?
}

public struct AiRunResult: Sendable, Hashable {
    public var text: String
    public var tasks: [AiTask]
    public var event: AiEventProposal?
}

public struct AiFoundMail: Sendable, Hashable, Identifiable {
    public var id: String
    public var accountId: String
    public var folder: String
    public var subject: String?
    public var fromName: String?
    public var fromEmail: String?
    public var date: String?
    public var snippet: String?
}

public struct AiChatTurn: Sendable, Hashable {
    public enum Role: String, Sendable { case user, assistant }
    public var role: Role
    public var content: String
    public init(role: Role, content: String) {
        self.role = role
        self.content = content
    }
}

/// A step of a stream.
public enum AiStreamEvent: Sendable {
    /// The next piece of text.
    case delta(String)
    /// Search mode: a search the model runs.
    case search(String)
    /// Search mode: the messages found.
    case found([AiFoundMail])
    /// What the model read by itself: a mail, a look into the calendar.
    case read(AiRead)
    /// What it wanted to look up in other mails, for the user to allow.
    case ask(AiAsk)
    /// `ai.run`: the final result.
    case result(AiRunResult)
}

/// A failure of the assistant: the server's code (`ai_disabled`, `ai_not_configured`, `ai_quota`,
/// `ai_unreachable`, `ai_provider_error`) or nil, with its message.
public struct AiFailure: Error, Sendable, Equatable {
    public var code: String?
    public var message: String?
    public var retryAfter: Int?

    /// `90` is `1:30`, and `3690` `1:01:30`: a daily limit can be hours away.
    static func countdown(_ seconds: Int) -> String {
        let two = { (n: Int) in String(format: "%02d", n) }
        let minutes = max(0, seconds) / 60
        let start = minutes < 60 ? "\(minutes)" : "\(minutes / 60):\(two(minutes % 60))"
        return "\(start):\(two(max(0, seconds) % 60))"
    }

    /// The sentence to show.
    public var text: String {
        switch code {
        case "ai_disabled": return String(localized: "L'assistant est désactivé.", bundle: .module)
        case "ai_not_configured": return String(localized: "L'assistant n'est pas configuré. Terminez sa configuration dans les réglages.", bundle: .module)
        case "ai_quota":
            if let retryAfter {
                return String(localized: "Le quota de l'assistant est atteint. Réessayez dans \(Self.countdown(retryAfter)).", bundle: .module)
            }
            return String(localized: "Le quota de l'assistant est atteint.", bundle: .module)
        case "ai_unreachable": return String(localized: "Le fournisseur de l'IA ne répond pas.", bundle: .module)
        case "ai_provider_error": return String(localized: "Le fournisseur de l'IA a refusé la demande (clé ou modèle à vérifier).", bundle: .module)
        default: return message ?? String(localized: "L'assistant n'a pas pu répondre.", bundle: .module)
        }
    }
}

extension PlimailClient {
    // No cookie jar, and a longer silence allowed than the 30 s of the other calls: a model may think a while
    // before its first word.
    private static let aiSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.timeoutIntervalForRequest = 120
        return URLSession(configuration: configuration, delegate: NoForeignRedirects(), delegateQueue: nil)
    }()

    public func aiSettings() async throws -> AiSettings {
        let request = try aiRequest(method: "GET", path: "settings", body: nil, accept: "application/json")
        let (data, response) = try await Self.aiSession.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw AiFailure(code: nil, message: nil) }
        if http.statusCode == 401, (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased().contains("json") {
            store.save(nil)
            throw PlimailError.unauthorized(nil)
        }
        guard http.statusCode == 200 else { throw Self.aiFailure(status: http.statusCode, data: data) }
        return try JSONDecoder().decode(AiSettings.self, from: data)
    }

    /// One action on a message of the user (`ai.run`). Streams `.delta` pieces, then `.result`.
    public func aiRun(
        action: AiAction, messageId: String? = nil, text: String? = nil, prompt: String? = nil,
        language: String? = nil, tone: String? = nil, timeZone: String? = nil
    ) -> AsyncThrowingStream<AiStreamEvent, Error> {
        var body: [String: Any] = ["action": action.rawValue]
        if let messageId { body["messageId"] = messageId }
        if let text { body["text"] = String(text.prefix(50_000)) }
        var options: [String: Any] = [:]
        if let tone { options["tone"] = tone }
        if let prompt { options["prompt"] = prompt }
        if let language { options["language"] = language }
        if let timeZone { options["timeZone"] = timeZone }
        if !options.isEmpty { body["options"] = options }
        return aiStream(path: "run", body: body, accept: "text/event-stream, application/json")
    }

    /// A conversation (`ai.chat`): the whole of it so far, the last turn being the user's. With a `messageId`
    /// the server reads that mail; `search` says whether the model may search the user's mail (false: the user turned it off,
    /// and the model gets no tool; nil: not said). `otherMails`: the user allowed, for this question, what an `.ask` named.
    public func aiChat(turns: [AiChatTurn], messageId: String? = nil, search: Bool? = nil, otherMails: Bool = false)
        -> AsyncThrowingStream<AiStreamEvent, Error>
    {
        aiStream(
            path: "chat", body: Self.aiChatBody(turns: turns, messageId: messageId, search: search, otherMails: otherMails),
            accept: "text/event-stream")
    }

    static func aiChatBody(turns: [AiChatTurn], messageId: String?, search: Bool?, otherMails: Bool) -> [String: Any] {
        let messages = turns.suffix(30).map { ["role": $0.role.rawValue, "content": String($0.content.prefix(20_000))] }
        var context: [String: Any] = ["draft": NSNull(), "replyTo": NSNull()]
        if let messageId { context["message"] = ["messageId": messageId] }
        // The search mode goes without a mail.
        if let search, messageId == nil || !search { context["search"] = search }
        if otherMails { context["otherMails"] = true }
        return ["messages": messages, "context": context]
    }

    // MARK: Plumbing

    private func aiRequest(method: String, path: String, body: [String: Any]?, accept: String) throws -> URLRequest {
        var url = serverURL
        for part in ["api", "ai", path] { url.appendPathComponent(part) }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(accept, forHTTPHeaderField: "Accept")
        switch store.load() {
        case .sessionCookie(let value)?:
            request.setValue("\(AuthMiddleware.sessionCookieName)=\(value)", forHTTPHeaderField: "Cookie")
        case .deviceToken(let token, _)?:
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        case nil:
            throw PlimailError.unauthorized(nil)
        }
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            // The CSRF guard of the cookie session.
            request.setValue("Plimail", forHTTPHeaderField: "X-Requested-With")
        }
        return request
    }

    static func aiFailure(status: Int, data: Data) -> AiFailure {
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let code = json?["code"] as? String
        let message = json?["error"] as? String
        // A gateway that times out says nothing about the provider: still "unreachable".
        if code == nil, status == 502 || status == 504 { return AiFailure(code: "ai_unreachable", message: nil) }
        return AiFailure(code: code, message: message, retryAfter: json?["retryAfter"] as? Int)
    }

    private func aiStream(path: String, body: [String: Any], accept: String) -> AsyncThrowingStream<AiStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            #if canImport(FoundationNetworking)
            continuation.finish(throwing: AiFailure(code: nil, message: "Streaming is not available here."))
            #else
            let request: URLRequest
            do { request = try aiRequest(method: "POST", path: path, body: body, accept: accept) } catch {
                continuation.finish(throwing: error)
                return
            }
            let task = Task {
                do {
                    let (bytes, response) = try await Self.aiSession.bytes(for: request)
                    guard let http = response as? HTTPURLResponse else { throw AiFailure(code: nil, message: nil) }
                    if http.statusCode != 200 {
                        var data = Data()
                        for try await byte in bytes { data.append(byte) }
                        if http.statusCode == 401, (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased().contains("json") {
                            self.store.save(nil)
                            throw PlimailError.unauthorized(nil)
                        }
                        throw Self.aiFailure(status: http.statusCode, data: data)
                    }
                    let type = http.value(forHTTPHeaderField: "Content-Type") ?? ""
                    if !type.contains("text/event-stream") {
                        // `ai.run` may answer with the whole result as JSON.
                        var data = Data()
                        for try await byte in bytes { data.append(byte) }
                        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                              let result = Self.aiResult(json)
                        else { throw AiFailure(code: "ai_provider_error", message: nil) }
                        continuation.yield(.delta(result.text))
                        continuation.yield(.result(result))
                        continuation.finish()
                        return
                    }
                    // `lines` drops the empty lines that end an event, so an event is read from its `data:`
                    // line, each one of the server's being a single line of JSON.
                    var event = "message"
                    var finished = false
                    for try await line in bytes.lines {
                        if line.hasPrefix("event:") {
                            event = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                            continue
                        }
                        guard line.hasPrefix("data:") else { continue }
                        let text = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                        let name = event
                        event = "message"
                        guard let json = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
                        else { throw AiFailure(code: nil, message: "Réponse illisible.") }
                        switch name {
                        case "delta":
                            if let piece = json["text"] as? String { continuation.yield(.delta(piece)) }
                        case "search":
                            if let query = json["query"] as? String { continuation.yield(.search(query)) }
                        case "found":
                            continuation.yield(.found(Self.aiFound(json)))
                        case "read":
                            if let read = AiRead.parse(json) { continuation.yield(.read(read)) }
                        case "ask":
                            if let ask = AiAsk.parse(json) { continuation.yield(.ask(ask)) }
                        case "result":
                            guard let result = Self.aiResult(json) else {
                                throw AiFailure(code: "ai_provider_error", message: nil)
                            }
                            continuation.yield(.result(result))
                            finished = true
                        case "done":
                            finished = true
                        case "error":
                            throw AiFailure(
                                code: json["code"] as? String, message: json["error"] as? String,
                                retryAfter: json["retryAfter"] as? Int)
                        default:
                            break
                        }
                        if finished { break }
                    }
                    // A stream cut before its end is a failure, not a shorter answer.
                    guard finished else { throw AiFailure(code: "ai_unreachable", message: nil) }
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    if let error = error as? URLError, error.code == .cancelled {
                        continuation.finish()
                    } else {
                        continuation.finish(throwing: error)
                    }
                }
            }
            continuation.onTermination = { _ in task.cancel() }
            #endif
        }
    }

    static func aiResult(_ json: [String: Any]) -> AiRunResult? {
        guard let text = json["text"] as? String else { return nil }
        let tasks = (json["tasks"] as? [[String: Any]] ?? []).compactMap { item -> AiTask? in
            guard let summary = item["summary"] as? String else { return nil }
            let due = (item["due"] as? [String: Any])?["value"] as? String
            return AiTask(summary: summary, description: item["description"] as? String, due: due)
        }
        var event: AiEventProposal?
        if let e = json["event"] as? [String: Any], let summary = e["summary"] as? String,
           let start = e["start"] as? String, let end = e["end"] as? String
        {
            event = AiEventProposal(
                summary: summary, start: start, end: end, allDay: e["allDay"] as? Bool ?? false,
                location: e["location"] as? String)
        }
        return AiRunResult(text: text, tasks: tasks, event: event)
    }

    static func aiFound(_ json: [String: Any]) -> [AiFoundMail] {
        (json["messages"] as? [[String: Any]] ?? []).compactMap { m in
            guard let id = m["id"] as? String else { return nil }
            return AiFoundMail(
                id: id, accountId: m["accountId"] as? String ?? "", folder: m["folder"] as? String ?? "",
                subject: m["subject"] as? String, fromName: m["fromName"] as? String,
                fromEmail: m["fromEmail"] as? String, date: m["date"] as? String, snippet: m["snippet"] as? String)
        }
    }
}
