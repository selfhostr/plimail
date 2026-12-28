public import Foundation

extension PlimailClient {
    /// The user's labels (`labels.list`).
    public func labels() async throws -> [MailLabel] {
        try await signedIn {
            switch try await client.labelsList() {
            case .ok(let ok):
                return try ok.body.json.labels.map { MailLabel(id: $0.id, name: $0.name, color: $0.color) }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Puts and takes labels on messages (`labels.apply`); returns the ids the server could not label.
    public func applyLabels(messageIds: [String], add: [String], remove: [String]) async throws -> Set<String> {
        try await signedIn {
            let body = Components.Schemas.MailLabelApplyBody(
                ids: messageIds, add: add.isEmpty ? nil : add, remove: remove.isEmpty ? nil : remove)
            switch try await client.labelsApply(body: .json(body)) {
            case .ok(let ok): return Set(try ok.body.json.failed.map(\.id))
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Reports a message as spam: the server moves it to the account's Junk folder (`mail.markSpam`).
    public func markSpam(messageId: String) async throws {
        try await signedIn {
            switch try await client.mailMarkSpam(path: .init(id: messageId)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// « Pas un spam »: the server moves the message back to the inbox (`mail.markHam`).
    public func markNotSpam(messageId: String) async throws {
        try await signedIn {
            switch try await client.mailMarkHam(path: .init(id: messageId)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Unsubscribes from the mailing list of a message (`mail.unsubscribe`).
    public func unsubscribe(messageId: String, manual: Bool = false) async throws -> UnsubscribeOutcome {
        try await signedIn {
            switch try await client.mailUnsubscribe(path: .init(id: messageId), query: .init(manual: manual ? "1" : nil)) {
            case .ok(let ok):
                let result = try ok.body.json
                if let sent = result.value1 {
                    if sent.oneClickFailed == true { return .failed }
                    if let text = sent.url, let url = URL(string: text) { return .page(url) }
                    if let mailto = sent.mailto { return .mailto(mailto) }
                    return .unavailable
                }
                return .oneClick
            case .badRequest: return .unavailable
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }
}
