public import Foundation

/// Where a tap on a widget leads in the app: `plimail-widget://agenda`. Anything else is refused.
public enum WidgetLink: Equatable, Hashable, Sendable {
    case agenda

    public static let scheme = "plimail-widget"

    public var url: URL {
        switch self {
        case .agenda: URL(string: "\(Self.scheme)://agenda")!
        }
    }

    public init?(url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            components.scheme?.lowercased() == Self.scheme, let host = components.host?.lowercased(),
            host == "agenda", components.path.split(separator: "/").isEmpty
        else { return nil }
        self = .agenda
    }
}
