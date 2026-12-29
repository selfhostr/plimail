public import Foundation
public import OpenAPIRuntime
import OpenAPIURLSession

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The API as the app uses it: the generated client (`openapi.json`, filtered by
/// `openapi-generator-config.yaml`) behind calls that speak in `Models.swift` types.
public final class PlimailClient: Sendable {
    public let serverURL: URL
    let store: ClientSession
    let client: Client
    let refreshGate = RefreshGate()
    let transport: any ClientTransport
    /// The session this client made for itself (none over a test transport): it keeps its delegate until it is invalidated.
    private let ownSession: URLSession?

    /// Over the network (URLSession).
    public convenience init(serverURL: URL, store: any CredentialStore) {
        self.init(serverURL: serverURL, store: store, optionalTransport: nil)
    }

    /// Over another transport: a test's `FixtureTransport`.
    public convenience init(serverURL: URL, store: any CredentialStore, transport: any ClientTransport) {
        self.init(serverURL: serverURL, store: store, optionalTransport: transport)
    }

    private init(serverURL: URL, store: any CredentialStore, optionalTransport transport: (any ClientTransport)?) {
        self.serverURL = serverURL
        let store = ClientSession(store)
        self.store = store
        let session = transport == nil ? Self.urlSession() : nil
        ownSession = session
        let transport = transport ?? URLSessionTransport(configuration: .init(session: session!, httpBodyProcessingMode: .buffered))
        self.transport = transport
        client = Client(
            serverURL: serverURL,
            configuration: Configuration(dateTranscoder: FlexibleISO8601Transcoder()),
            transport: transport,
            // The signals and the colours first: they read the answer the credential's retry, if any, ended with.
            middlewares: [
                BusyMiddleware(), FileTypeMiddleware(), SignalsMiddleware(), EventColorMiddleware(), AuthMiddleware(store: store), ApiShapeMiddleware(),
            ]
        )
    }

    deinit { ownSession?.finishTasksAndInvalidate() }

    /// No shared cookie jar: the session cookie lives in the `CredentialStore` only.
    static func urlSession() -> URLSession {
        URLSession(configuration: urlSessionConfiguration(), delegate: NoForeignRedirects(), delegateQueue: nil)
    }

    static func urlSessionConfiguration() -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.timeoutIntervalForRequest = 30
        if let language = AppLanguage.requestHeader() {
            configuration.httpAdditionalHeaders = ["Accept-Language": language]
        }
        return configuration
    }

    public var hasCredential: Bool { store.load() != nil }

    /// Whether `serverURL` answers like a Plimail server, asked with no credential at all: what this phone still holds
    /// belongs to the server it was signed in to, not to one that was just typed or scanned.
    public static func probe(_ serverURL: URL) async throws {
        try await signedOut(serverURL).probe()
    }

    /// A client that holds nothing of this phone's.
    static func signedOut(_ serverURL: URL, transport: (any ClientTransport)? = nil) -> PlimailClient {
        let store = InMemoryCredentialStore()
        guard let transport else { return PlimailClient(serverURL: serverURL, store: store) }
        return PlimailClient(serverURL: serverURL, store: store, transport: transport)
    }

    func probe() async throws {
        switch try await client.authMe() {
        case .ok, .unauthorized: return
        case let other: throw Self.rejection(other)
        }
    }

    public func login(username: String, password: String) async throws -> LoginResult {
        store.start()
        switch try await client.authLogin(body: .json(.init(username: username, password: password))) {
        case .ok(let ok):
            let payload = try ok.body.json
            // The generated variants are positional (`value1`...): the types written out make a reordered
            // union a compile error rather than a wrong answer.
            let signedIn: Components.Schemas.SignedInBody? = payload.value1
            if let signedIn { return .signedIn(User(signedIn.user)) }
            guard let challenge: Components.Schemas.LoginChallenge = payload.value2 else {
                throw PlimailError.rejected("ok", message: nil)
            }
            let totp: Components.Schemas.LoginTotpChallenge? = challenge.value2
            let emailCode: Components.Schemas.LoginEmailOtpChallenge? = challenge.value1
            if totp != nil { return .totpRequired }
            if emailCode != nil { return .unsupportedChallenge("emailOTP") }
            return .unsupportedChallenge("mfaEnrollment")
        case .unauthorized(let response):
            throw PlimailError.unauthorized(try? response.body.json.error)
        case let other:
            throw Self.rejection(other)
        }
    }

    /// The second step of `login`, on the session cookie it set.
    public func verifyTOTP(code: String) async throws -> User {
        let code = code.filter { !$0.isWhitespace }
        switch try await client.authTotpChallenge(body: .json(.init(code: code))) {
        case .ok(let ok):
            return User(try ok.body.json.user)
        case .unauthorized(let response):
            throw PlimailError.unauthorized(try? response.body.json.error)
        case let other:
            throw Self.rejection(other)
        }
    }

    public func currentUser() async throws -> User {
        try await signedIn {
            switch try await client.authMe() {
            case .ok(let ok):
                let user = try ok.body.json.user
                return User(id: user.id, username: user.username, displayName: user.displayName)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func accounts() async throws -> [MailAccount] {
        try await signedIn {
            let (output, signals) = try await withSignals { try await client.accountsList() }
            switch output {
            case .ok(let ok):
                return try ok.body.json
                    .filter { $0.enabled != false }
                    .map {
                        MailAccount(
                            id: $0.id, name: $0.name, email: $0.emailAddress, color: $0.color,
                            hasError: $0.syncError != nil || signals.syncStatus[$0.id]?.hasError == true,
                            senderName: $0.senderName?.nilIfEmpty,
                            aliases: $0.aliases.map { alias in SenderAlias(id: alias.id, name: alias.name, email: alias.email, signature: alias.signature) },
                            signatureId: $0.signatureId, signatureHtml: $0.signature,
                            signatureEnabled: $0.signatureEnabled, syncStatus: signals.syncStatus[$0.id])
                    }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func mailboxes(accountId: String) async throws -> [Mailbox] {
        try await signedIn {
            switch try await client.mailListFolders(path: .init(id: accountId)) {
            case .ok(let ok):
                return try ok.body.json.filter { !$0.noSelect }.map(Mailbox.init)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func messages(accountId: String, mailboxPath: String, limit: Int = 50) async throws -> [MessageSummary] {
        try await messagePage(accountId: accountId, mailboxPath: mailboxPath, limit: limit).messages
    }

    /// One page of a mailbox, newest first: the first one, or the one after `cursor`.
    public func messagePage(
        accountId: String, mailboxPath: String, limit: Int = 50, cursor: String? = nil, conversations: Bool = false
    )
        async throws -> MessagePage
    {
        try await signedIn {
            // A label's list names no folder and no account: the server spans every folder but Trash and Junk.
            let source = MessageFeed.Source(accountId: accountId, path: mailboxPath)
            let label = source.labelId
            let query = Operations.MailListMessages.Input.Query(
                accountId: label == nil ? accountId : nil, folder: label == nil ? mailboxPath : nil, limit: limit,
                conversations: conversations && label == nil ? "true" : nil, label: label, cursor: cursor)
            let (output, signals) = try await withSignals { try await client.mailListMessages(query: query) }
            switch output {
            case .ok(let ok):
                let list = try ok.body.json
                // Without `conversations` the server answers the flat list; with it, the same rows plus `conversation`.
                // A server that does not know the parameter ignores it, and its rows carry no conversation.
                if let flat = list.value2 {
                    return MessagePage(messages: signals.marked(flat.messages.map(MessageSummary.init)), nextCursor: flat.nextCursor)
                }
                return MessagePage(messages: [], nextCursor: nil)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Ends the session on the server when it can, and forgets the credential in any case.
    public func logout() async {
        defer { store.end() }
        _ = try? await client.authLogout(body: .json(.init()))
    }

    /// A refused credential is forgotten, so that the app goes back to the sign-in screen. An answer that comes once somebody else
    /// has signed in is dropped.
    func signedIn<T>(_ call: () async throws -> T) async throws -> T {
        do {
            let answer = try await call()
            try store.check()
            return answer
        } catch PlimailError.unauthorized(let message) {
            throw store.refused(message)
        }
    }

    static func rejection(_ output: Any) -> PlimailError {
        let mirror = Mirror(reflecting: output)
        return .rejected(mirror.children.first?.label ?? String(describing: output), message: nil)
    }

    /// The network error behind a failed call, if any: the generated client hands what URLSession throws over
    /// inside a `ClientError`, where `error as? URLError` does not see it.
    public static func networkError(_ error: any Error) -> URLError? {
        if let error = error as? URLError { return error }
        if let error = error as? ClientError { return networkError(error.underlyingError) }
        return nil
    }
}

/// The API writes `toISOString()` (`2026-12-02T08:14:00.000Z`); some values come without the fraction.
struct FlexibleISO8601Transcoder: DateTranscoder {
    func encode(_ date: Date) throws -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    func decode(_ text: String) throws -> Date {
        if let date = try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
            return date
        }
        return try Date(text, strategy: Date.ISO8601FormatStyle())
    }
}

extension User {
    init(_ user: Components.Schemas.AuthUser) {
        self.init(id: user.id, username: user.username, displayName: user.displayName)
    }
}

extension Mailbox {
    init(_ folder: Components.Schemas.MailFolder) {
        self.init(
            id: folder.id,
            accountId: folder.accountId,
            path: folder.path,
            name: folder.name,
            role: Role(specialUse: folder.specialUse, path: folder.path),
            unreadCount: folder.unreadCount,
            totalCount: folder.totalCount,
            isHidden: folder.synced == false,
            delimiter: folder.delimiter
        )
    }
}

extension Mailbox.Role {
    init(specialUse: String?, path: String) {
        switch specialUse?.lowercased() {
        case "\\inbox": self = .inbox
        case "\\sent": self = .sent
        case "\\drafts": self = .drafts
        case "\\archive", "\\all": self = .archive
        case "\\junk": self = .junk
        case "\\trash": self = .trash
        default: self = path.uppercased() == "INBOX" ? .inbox : .other
        }
    }
}

extension MessageSummary {
    init(_ row: Components.Schemas.MessageListItem) {
        self.init(
            id: row.id, accountId: row.accountId, subject: row.subject, fromName: row.fromName, fromEmail: row.fromEmail, date: row.date,
            snippet: row.snippet, isRead: row.isRead, isStarred: row.isStarred, hasAttachments: row.hasAttachments,
            to: Self.addresses(row.toAddresses), labels: row.labels,
            conversation: row.conversation.map {
                ConversationInfo(
                    threadId: $0.threadId, count: $0.count, subject: $0.subject,
                    role: $0.role == .sent ? .sent : .folder, more: $0.more)
            },
            senderVerified: row.senderVerified, folder: row.folder)
    }

    static func addresses(_ list: [Components.Schemas.MailAddress]?) -> [MailAddress] {
        (list ?? []).map { MailAddress(name: $0.name, email: $0.email) }
    }
}

/// A redirect to another host (a captive Wi-Fi's sign-in page) is not followed, so that the token never leaves for it; the
/// answer is the redirect itself, which `ApiShapeMiddleware` takes for "no server". One on the same host and scheme
/// goes on.
final class NoForeignRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        let from = task.originalRequest?.url
        let to = request.url
        let same = from?.host() == to?.host() && from?.scheme == to?.scheme && from?.port == to?.port
        completionHandler(same ? request : nil)
    }
}
