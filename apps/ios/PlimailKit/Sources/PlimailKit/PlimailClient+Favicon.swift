public import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The answer to one favicon request.
public enum SenderFaviconResult: Sendable, Equatable {
    case image(Data)
    /// The server has no icon for the domain (404) or refuses it (400): not worth asking again this session.
    case missing
    /// Not known now: a network failure or timeout, a 429 or 5xx, or a 404 the server marks as transient
    /// (`X-Favicon-Miss: transient`: the site timed out or answered 5xx). Worth asking again later.
    case unavailable

    /// The result of an HTTP answer.
    public static func of(status: Int, missHeader: String?, data: Data) -> SenderFaviconResult {
        switch status {
        case 200: return data.isEmpty ? .missing : .image(data)
        case 400: return .missing
        case 404: return missHeader?.lowercased() == "transient" ? .unavailable : .missing
        default: return .unavailable
        }
    }
}

extension PlimailClient {
    private static let faviconSession = PlimailClient.urlSession()

    /// The icon of a sender's domain (`GET /api/sender-favicons/:domain`, the web's list route). Not part of the
    /// generated client, which does not carry binary routes: the credential is put on the request here.
    public func senderFavicon(domain: String) async -> SenderFaviconResult {
        guard !domain.isEmpty, let credential = store.load() else { return .unavailable }
        var url = serverURL
        for part in ["api", "sender-favicons", domain] { url.appendPathComponent(part) }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        switch credential {
        case .sessionCookie(let value):
            request.setValue("\(AuthMiddleware.sessionCookieName)=\(value)", forHTTPHeaderField: "Cookie")
        case .deviceToken(let token, _):
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        guard let (data, response) = try? await Self.faviconSession.data(for: request),
              let http = response as? HTTPURLResponse
        else { return .unavailable }
        return .of(status: http.statusCode, missHeader: http.value(forHTTPHeaderField: "X-Favicon-Miss"), data: data)
    }
}

/// What the app remembers of the domains whose icon it could not show: a definitive miss for the session, a
/// failure (network, timeout, 429, 5xx, a transient miss) only until a retry delay has passed, 1 minute after the
/// first failure, then 10 minutes. A domain is never given up for the whole session over one bad moment.
public struct FaviconMisses: Sendable {
    public static let retryDelays: [TimeInterval] = [60, 600]

    private var missing: Set<String> = []
    private var failures: [String: (count: Int, retryAt: Date)] = [:]

    public init() {}

    /// nil: the domain may be asked now. Else how long to wait, `.infinity` for a definitive miss.
    public func wait(for domain: String, now: Date = Date()) -> TimeInterval? {
        if missing.contains(domain) { return .infinity }
        guard let failure = failures[domain] else { return nil }
        let left = failure.retryAt.timeIntervalSince(now)
        return left > 0 ? left : nil
    }

    public mutating func record(_ result: SenderFaviconResult, for domain: String, now: Date = Date()) {
        switch result {
        case .image:
            failures[domain] = nil
        case .missing:
            failures[domain] = nil
            missing.insert(domain)
        case .unavailable:
            let count = (failures[domain]?.count ?? 0) + 1
            let delay = Self.retryDelays[min(count, Self.retryDelays.count) - 1]
            failures[domain] = (count, now.addingTimeInterval(delay))
        }
    }
}

extension MessageSummary {
    /// The domain to ask a favicon for, or nil when the sender is a person on a mail provider (the web's
    /// `faviconDomain`, which the server's checks mirror).
    public var faviconDomain: String? { Self.faviconDomain(email: fromEmail) }

    /// The same for any address: a list row of the user's own mail asks for its first recipient's icon.
    public static func faviconDomain(email: String?) -> String? {
        guard let email, let at = email.lastIndex(of: "@") else { return nil }
        let domain = email[email.index(after: at)...].trimmingCharacters(in: .whitespaces).lowercased()
        let labels = domain.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, let last = labels.last, last.count >= 2,
              domain.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }),
              !labels.contains(where: \.isEmpty)
        else { return nil }
        if Self.reservedLabels.contains(String(last)) || domain.hasSuffix(".home.arpa") { return nil }
        return Self.personalProviders.contains(domain) ? nil : domain
    }

    private static let reservedLabels: Set<String> = [
        "localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "invalid", "test",
        "example", "onion", "arpa",
    ]

    private static let personalProviders: Set<String> = [
        "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.fr", "live.com", "msn.com",
        "yahoo.com", "yahoo.fr", "icloud.com", "me.com", "mac.com", "proton.me", "protonmail.com", "pm.me",
        "gmx.ch", "gmx.net", "gmx.de", "gmx.fr", "bluewin.ch", "orange.fr", "free.fr", "laposte.net",
        "wanadoo.fr", "sfr.fr", "aol.com", "mail.com", "fastmail.com", "tutanota.com", "tuta.io",
        "infomaniak.com", "ik.me",
    ]
}
