public import Foundation
import HTTPTypes
internal import OpenAPIRuntime

extension PlimailClient {
    /// The body as a download ahead of its opening reads it (`mail.getBody` with `prefetch=1`): the server then asks for
    /// nothing to be marked read and may answer `204` with `X-Prefetch: later`, or `429` / `503` when it is busy.
    public func prefetchBody(messageId: String) async throws -> PrefetchedBody {
        let operation = "mail_getBody"
        let path = "/api/mail/messages/\(messageId)/body?prefetch=1"
        return try await signedIn {
            let request = HTTPRequest(method: .get, scheme: nil, authority: nil, path: path)
            let (response, body) = try await AuthMiddleware(store: store).intercept(
                request, body: nil, baseURL: serverURL, operationID: operation
            ) { request, body, baseURL in
                try await transport.send(request, body: body, baseURL: baseURL, operationID: operation)
            }
            try ApiShapeMiddleware.verify(response, operationID: operation)
            switch response.status.code {
            case 200:
                guard let body else { throw PlimailError.rejected("emptyBody", message: nil) }
                let data = try await Data(collecting: body, upTo: 16 << 20)
                let row = try JSONDecoder().decode(Components.Schemas.MessageBody.self, from: data)
                var kept = MessageBody(row)
                kept.trackers = TrackerCount(total: Int(row.trackersBlocked), pixels: nil, links: nil)
                kept.senderWarning = ServerSignals.parse(data, operationID: "mail_getBody").senderWarning
                return .body(kept)
            case 204:
                switch response.headerFields[HTTPField.Name("X-Prefetch")!]?.lowercased() {
                case "later": return .later
                case "repair": return .repair
                case "never": return .never
                // Nothing known: an empty body is not a mail. Nothing is kept.
                default: return .unusable
                }
            case 429, 503: return .busy
            case 401: throw PlimailError.unauthorized(nil)
            default: throw PlimailError.rejected("status\(response.status.code)", message: nil)
            }
        }
    }

    /// This client as the keeper's source of mail.
    public var offlineSource: any OfflineSource { ClientOfflineSource(client: self) }
}

private struct ClientOfflineSource: OfflineSource {
    let client: PlimailClient

    func accounts() async throws -> [MailAccount] { try await client.accounts() }
    func mailboxes(accountId: String) async throws -> [Mailbox] { try await client.mailboxes(accountId: accountId) }
    func messagePage(accountId: String, mailboxPath: String, limit: Int, cursor: String?) async throws -> MessagePage {
        try await client.messagePage(accountId: accountId, mailboxPath: mailboxPath, limit: limit, cursor: cursor)
    }
    func message(id: String) async throws -> MessageDetail { try await client.message(id: id) }
    func prefetchBody(messageId: String) async throws -> PrefetchedBody { try await client.prefetchBody(messageId: messageId) }
    func body(messageId: String) async throws -> MessageBody { try await client.body(messageId: messageId) }
    func attachment(messageId: String, part: String, maxBytes: Int) async throws -> Data {
        try await client.attachment(messageId: messageId, part: part, maxBytes: maxBytes)
    }
}
