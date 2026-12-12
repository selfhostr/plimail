public import Foundation
internal import OpenAPIRuntime

// What the composer asks of the server besides sending: the original of a reply or a forward as HTML with its
// inline images (`mailSend.getQuote`), and the reply templates kept in the preferences.

/// A reusable text of the user's (`replyTemplates`); its HTML is turned into text where the composer is plain.
public struct MailTemplate: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var html: String

    public init(id: String, name: String, html: String) {
        self.id = id
        self.name = name
        self.html = html
    }

    /// The template as the text put in the message.
    public var text: String { MessageBody(html: html, text: nil).plainText ?? "" }
}

/// The original of a reply or a forward, sanitized by the server, with the inline images its HTML shows as
/// `cid:` references: they leave as parts of the original, under their Content-ID.
public struct MessageQuote: Sendable, Hashable {
    public struct Inline: Sendable, Hashable {
        public var part: String
        public var contentId: String
        public var size: Int
    }

    public var html: String?
    public var inline: [Inline]
}

extension PlimailClient {
    public func quote(messageId: String) async throws -> MessageQuote {
        try await signedIn {
            switch try await client.mailSendGetQuote(path: .init(id: messageId)) {
            case .ok(let ok):
                let quote = try ok.body.json
                return MessageQuote(
                    html: quote.html,
                    inline: quote.inline.map { .init(part: $0.part, contentId: $0.contentId, size: Int($0.size)) })
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func replyTemplates() async throws -> [MailTemplate] {
        try await signedIn {
            switch try await client.authGetPreferences() {
            case .ok(let ok):
                let preferences = try ok.body.json
                return (preferences.replyTemplates ?? []).map { MailTemplate(id: $0.id, name: $0.name, html: $0.html) }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }
}
