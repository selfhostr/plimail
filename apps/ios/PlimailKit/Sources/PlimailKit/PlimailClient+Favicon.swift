public import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

extension PlimailClient {
    private static let faviconSession = PlimailClient.urlSession()

    /// The icon of a sender's domain (`GET /api/sender-favicons/:domain`, the web's list route): the image bytes,
    /// or nil when the server has none (404), refuses the domain (400), or the call fails. Not part of the
    /// generated client, which does not carry binary routes: the credential is put on the request here.
    public func senderFavicon(domain: String) async -> Data? {
        guard !domain.isEmpty, let credential = store.load() else { return nil }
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
              let http = response as? HTTPURLResponse, http.statusCode == 200, !data.isEmpty
        else { return nil }
        return data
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
