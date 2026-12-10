public import Foundation

/// Where a tap on a widget leads in the app: `plimail-widget://inbox`, `plimail-widget://agenda` or
/// `plimail-widget://message/<account id>/<message id>`. Both ids are UUIDs, as in a notification's link: anything
/// else is refused, so a URL never puts an arbitrary string into an API path.
public enum WidgetLink: Equatable, Hashable, Sendable {
    case inbox
    case agenda
    case message(accountId: String, messageId: String)

    public static let scheme = "plimail-widget"

    /// Nil for ids that are not UUIDs.
    public static func message(_ message: WidgetSnapshot.Message) -> WidgetLink? {
        guard UUID(uuidString: message.accountId) != nil, UUID(uuidString: message.id) != nil else { return nil }
        return .message(accountId: message.accountId.lowercased(), messageId: message.id.lowercased())
    }

    public var url: URL {
        switch self {
        case .inbox: URL(string: "\(Self.scheme)://inbox")!
        case .agenda: URL(string: "\(Self.scheme)://agenda")!
        case .message(let account, let message): URL(string: "\(Self.scheme)://message/\(account)/\(message)")!
        }
    }

    public init?(url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            components.scheme?.lowercased() == Self.scheme, let host = components.host?.lowercased()
        else { return nil }
        let parts = components.path.split(separator: "/").map(String.init)
        switch host {
        case "inbox" where parts.isEmpty:
            self = .inbox
        case "agenda" where parts.isEmpty:
            self = .agenda
        case "message" where parts.count == 2:
            guard UUID(uuidString: parts[0]) != nil, UUID(uuidString: parts[1]) != nil else { return nil }
            self = .message(accountId: parts[0].lowercased(), messageId: parts[1].lowercased())
        default:
            return nil
        }
    }
}
