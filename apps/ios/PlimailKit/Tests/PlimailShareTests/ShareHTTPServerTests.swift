import Foundation
import Testing

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

@testable import PlimailShare

private actor Wire: ShareTransport {
    var requests: [URLRequest] = []
    var answers: [(Int, String)] = []
    var error: URLError?
    var delay = 0.0
    func wait(_ seconds: Double) { delay = seconds }
    func answer(_ list: [(Int, String)]) { answers = list }
    func fail(_ code: URLError.Code) { error = URLError(code) }

    func send(_ request: URLRequest, file: URL?, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, Int) {
        requests.append(request)
        if let error { throw error }
        if delay > 0 { try await Task.sleep(for: .seconds(delay)) }
        let (status, body) = answers.removeFirst()
        return (Data(body.utf8), status)
    }
}

/// The sessions a Keychain would give, the last one again and again.
private final class Sessions: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [ShareSession?]
    init(_ list: [ShareSession?]) { self.list = list }
    func next() -> ShareSession? { lock.withLock { list.count > 1 ? list.removeFirst() : list[0] } }
}

@Suite struct ShareRequests {
    private let wire = Wire()
    private static let base = URL(string: "https://mail.example.org")!
    private func session(_ token: String = "SECRET") -> ShareSession { ShareSession(server: Self.base, token: token) }
    private func server(_ sessions: [ShareSession?]? = nil, owner: String = "u1@https://mail.example.org") -> ShareHTTPServer {
        let list = Sessions(sessions ?? [session()])
        return ShareHTTPServer(owner: owner, transport: wire, session: { list.next() })
    }

    @Test func theTokenIsInTheHeaderOnly() async throws {
        await wire.answer([(201, #"{"attachment":{"id":"a1"}}"#), (201, #"{"message":{"id":"m"}}"#)])
        let server = server()
        #expect(try await server.shareUpload(
            conversationId: "c", file: URL(fileURLWithPath: "/x"), name: "Été 1/2.pdf", contentType: "application/pdf", progress: { _ in }) == "a1")
        try await server.sharePost(conversationId: "c", text: "Oui", title: nil, attachmentIds: ["a1"])
        let sent = await wire.requests
        #expect(sent[0].url?.absoluteString == "https://mail.example.org/api/chat/conversations/c/attachments")
        #expect(sent[0].value(forHTTPHeaderField: "X-Filename") == "%C3%89t%C3%A9%201%2F2.pdf")
        #expect(sent[0].value(forHTTPHeaderField: "Content-Type") == "application/pdf")
        #expect(sent.allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == "Bearer SECRET" && $0.value(forHTTPHeaderField: "X-Requested-With") == "Plimail" })
        #expect(!sent.contains { $0.url!.absoluteString.contains("SECRET") })
        let body = try #require(try JSONSerialization.jsonObject(with: sent[1].httpBody!) as? [String: Any])
        #expect(body["text"] as? String == "Oui" && body["attachmentIds"] as? [String] == ["a1"] && body["title"] == nil)
        // Nor in what a log would print.
        var dumped = ""
        dump(session(), to: &dumped)
        #expect(!"\(session()) \(String(reflecting: session())) \(dumped)".contains("SECRET"))
    }

    @Test func aRevokedSession() async {
        await wire.answer([(401, "{}")])
        await #expect(throws: ShareServerError.signedOut) { try await server().shareContext() }
        await #expect(throws: ShareServerError.signedOut) { try await server([nil]).shareContext() }
        #expect(await wire.requests.count == 1)
    }

    private func who(_ id: String) -> (Int, String) { (200, #"{"user":{"id":"\#(id)"}}"#) }

    @Test func aTokenRenewedInBetweenIsReadAgain() async throws {
        await wire.answer([(401, "{}"), who("u1"), (200, #"{"messages":[{"seq":"7","text":"a"}],"hasMore":true}"#)])
        #expect(try await server([session("OLD"), session("NEW")]).shareNewestSeq(conversationId: "c") == "7")
        #expect(await wire.requests.map { $0.value(forHTTPHeaderField: "Authorization") } == ["Bearer OLD", "Bearer NEW", "Bearer NEW"])
        #expect(await wire.requests[1].url?.path == "/api/auth/me")
    }

    @Test func aRefusedShareIsNotSentAgainAsSomebodyElse() async {
        await wire.answer([(401, "{}"), who("u2"), (201, #"{"message":{"id":"m"}}"#)])
        await #expect(throws: ShareServerError.signedOut) {
            try await server([session("OLD"), session("OTHER")]).sharePost(conversationId: "c", text: "Oui", title: nil, attachmentIds: [])
        }
        #expect(await wire.requests.map { $0.url?.lastPathComponent } == ["messages", "me"])
    }

    @Test func theNextStepOfAShareIsNotSentAsSomebodyElse() async throws {
        let me = #"{"org":{"id":"o"},"userId":"u1"}"#
        await wire.answer([(200, me), (200, #"{"conversations":[]}"#), who("u2"), (201, #"{"message":{"id":"m"}}"#)])
        let server = server([session("OLD"), session("OLD"), session("OTHER")])
        _ = try await server.shareContext()
        await #expect(throws: ShareServerError.signedOut) {
            try await server.sharePost(conversationId: "c", text: "Oui", title: nil, attachmentIds: [])
        }
        #expect(await wire.requests.allSatisfy { $0.httpMethod == "GET" })
    }

    @Test func nothingIsInDoubtWhenOnlyTheOwnerCouldNotBeAsked() async {
        await wire.answer([(401, "{}"), (503, "{}")])
        await #expect(throws: ShareServerError.offline) {
            try await server([session("OLD"), session("NEW")]).sharePost(conversationId: "c", text: "Oui", title: nil, attachmentIds: [])
        }
    }

    @Test func onlyAsTheAccountOfTheShare() async throws {
        let me = #"{"org":{"id":"o"},"userId":"U1","features":{"maxAttachmentBytes":9}}"#
        await wire.answer([(200, me), (200, #"{"conversations":[{"id":"a","posts":true},{"id":"b"}]}"#), (200, me)])
        #expect(try await server().shareContext() == ShareContext(userId: "U1", hasChat: true, maxFileBytes: 9, postsChannels: ["a"]))
        await #expect(throws: ShareServerError.signedOut) { try await server(owner: "u2@https://mail.example.org").shareContext() }
    }

    @Test func theLockIsOffOnlyWhenTheServerSaysSo() async {
        func me(_ id: String, _ rest: String) -> (Int, String) { (200, #"{"user":{"id":"\#(id)"\#(rest)}}"#) }
        await wire.answer([
            me("u1", #","hasLockPin":false"#), me("u1", #","hasLockPin":true"#), me("u1", ""), me("u2", #","hasLockPin":false"#),
            (500, "{}"), (401, "{}"), (200, "<html>"),
        ])
        var said: [ShareHTTPServer.Lock] = []
        for _ in 0..<7 { said.append(await server().lock()) }
        #expect(said == [.off, .on, .unknown, .unknown, .unknown, .signedOut, .unknown])
        #expect(await wire.requests.allSatisfy { $0.url?.path == "/api/auth/me" && $0.httpMethod == "GET" })
        #expect(await server([nil]).lock() == .unknown)
        await wire.answer([me("u1", #","hasLockPin":false"#)])
        await wire.wait(5)
        let start = Date.now
        #expect(await server().lock(within: 0.1) == .unknown)
        #expect(Date.now.timeIntervalSince(start) < 3)
        await wire.fail(.notConnectedToInternet)
        #expect(await server().lock() == .unknown)
    }

    @Test func theMessagesSinceAMark() async throws {
        await wire.answer([
            (200, #"{"messages":[{"seq":"8","authorId":"me","text":"c","attachments":[{"id":"x"}]},{"seq":"9","authorId":"me","webhookId":"w","text":"d"}],"hasMore":true}"#),
            (200, #"{"messages":[{"seq":"6","text":"a"},{"seq":"7","authorId":"me","text":"b","editedAt":"2026-12-23T10:00:00Z"}],"hasMore":true}"#),
        ])
        let seen = try await server().shareMessages(conversationId: "c", after: "6")
        #expect(seen == [
            ShareSeen(authorId: "me", text: "c", attachmentIds: ["x"]), ShareSeen(authorId: nil, text: "d"),
            ShareSeen(authorId: "me", text: "b", isChanged: true),
        ])
        #expect(await wire.requests[1].url?.query?.contains("before=8") == true)
    }

    @Test func whatAFailureSaysOfTheRequest() async {
        await wire.answer([(413, "{}"), (201, "not json")])
        await #expect(throws: ShareServerError.status(413)) { try await server().shareOpenDirect(userId: "u") }
        await #expect(throws: ShareServerError.lost) { try await server().shareOpenDirect(userId: "u") }
        for (code, expected) in [(URLError.Code.notConnectedToInternet, ShareServerError.offline), (.timedOut, .lost), (.networkConnectionLost, .lost), (.cancelled, .lost)] {
            await wire.fail(code)
            await #expect(throws: expected) { try await server().shareOpenDirect(userId: "u") }
        }
    }
}
