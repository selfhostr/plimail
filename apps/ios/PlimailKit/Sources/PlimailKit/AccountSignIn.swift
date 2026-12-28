public import Foundation

// Adding a mail account starts with its address: the server says what comes next (`signIn` of accounts.autodiscover,
// specs/api/oauth.md, "One way in") and the app follows it. Pure rules, no screen and no network.

/// What the server says to show after the address.
public enum AccountSignInMethod: Sendable, Hashable {
    /// The provider's own page, in a browser signed in to Plimail.
    case redirect
    /// A code to type at Microsoft.
    case code
    /// The usual form.
    case password
    /// Microsoft, which takes no password, on a server that has no app for this kind of account.
    case unavailable
    /// Something a later server added.
    case unknown

    init(_ value: String) {
        switch value {
        case "redirect": self = .redirect
        case "code": self = .code
        case "password": self = .password
        case "unavailable": self = .unavailable
        default: self = .unknown
        }
    }
}

/// The screen that follows the address, or the « Se reconnecter » of an account.
public enum AccountSignInRoute: Sendable, Hashable {
    /// The servers and the password.
    case form
    /// Gmail without a Google app on the server: two steps, then an app password.
    case gmail
    /// A code to type at Microsoft.
    case code
    /// The phone has no browser sign-in: it is done with Plimail on a computer.
    case computer
    /// An administrator has to set Microsoft up first. `personal`: Outlook.com, Hotmail, Live, MSN.
    case unavailable(personal: Bool)
    /// The account was signed in with a provider this server no longer offers.
    case notOffered
}

/// The answer of `POST /api/accounts/autodiscover`: the servers of an address and how it signs in.
public struct DiscoveredServers: Sendable, Hashable {
    public var imapHost: String
    public var imapPort: Int
    public var imapSecurity: String
    /// Empty when the server found none.
    public var smtpHost: String
    public var smtpPort: Int
    public var smtpSecurity: String
    public var username: String
    public var smtpUsername: String?
    /// `google` or `microsoft` when one of them hosts the mailbox.
    public var oauth: String?
    /// Nil from a server older than the sign-in with a code.
    public var signIn: AccountSignInMethod?
    /// `personal` or `work` for a Microsoft account.
    public var microsoftAccount: String?

    static func decode(_ data: Data) throws -> DiscoveredServers {
        struct Side: Decodable {
            var host: String
            var port: Int
            var tls: String
        }
        struct Reply: Decodable {
            var imap: Side
            var smtp: Side?
            var username: String
            var smtpUsername: String?
            var oauth: String?
            var signIn: String?
            var microsoftAccount: String?
        }
        let r = try JSONDecoder().decode(Reply.self, from: data)
        return DiscoveredServers(
            imapHost: r.imap.host, imapPort: r.imap.port, imapSecurity: r.imap.tls, smtpHost: r.smtp?.host ?? "",
            smtpPort: r.smtp?.port ?? 465, smtpSecurity: r.smtp?.tls ?? "SSL", username: r.username,
            smtpUsername: r.smtpUsername, oauth: r.oauth, signIn: r.signIn.map(AccountSignInMethod.init),
            microsoftAccount: r.microsoftAccount)
    }

    /// Where a new account goes on. Without `signIn` (an older server) it is the form, as before.
    public var route: AccountSignInRoute {
        switch signIn {
        case nil: .form
        case .code: .code
        case .redirect, .unknown: .computer
        case .unavailable: .unavailable(personal: microsoftAccount == "personal")
        case .password:
            switch oauth {
            case "google": .gmail
            // Never a password for Microsoft, whatever the answer mixes.
            case "microsoft": .unavailable(personal: microsoftAccount == "personal")
            default: .form
            }
        }
    }

    /// Where the « Se reconnecter » of an account connected through `provider` goes on.
    public func repairRoute(provider: String) -> AccountSignInRoute {
        guard let signIn else { return .computer }
        guard provider == "microsoft" else {
            return signIn == .redirect || signIn == .unknown ? .computer : .notOffered
        }
        switch signIn {
        // A personal account opened on another address: nothing in the address says Microsoft, the account does. The
        // server checks that it is one (oauth.deviceStart with its id).
        case .code, .password: return .code
        case .redirect, .unknown: return .computer
        case .unavailable: return .unavailable(personal: microsoftAccount == "personal")
        }
    }

    /// The form of a new account, filled with what was found.
    public func form(email: String) -> AccountForm {
        var form = AccountForm()
        form.email = email
        form.name = email
        form.imapHost = imapHost
        form.imapPort = imapPort
        form.imapSecurity = imapSecurity
        form.smtpHost = smtpHost
        form.smtpPort = smtpPort
        form.smtpSecurity = smtpSecurity
        // The server writes the domain in small letters: the same address is not an identifier of its own.
        form.user = username.caseInsensitiveCompare(email) == .orderedSame ? "" : username
        form.smtpUser = smtpUsername ?? ""
        return form
    }
}

/// The address of an account, as it is typed or pasted.
public enum AccountAddress {
    /// Without the spaces a keyboard's suggestion or a paste leaves around or inside it. The capitals stay: the server compares
    /// addresses without them.
    public static func typed(_ text: String) -> String {
        String(text.unicodeScalars.filter { scalar in
            !scalar.properties.isWhitespace && scalar.properties.generalCategory != .format
                && scalar.properties.generalCategory != .control
        }.map(Character.init))
    }

    public static func same(_ one: String, _ other: String) -> Bool {
        typed(one).caseInsensitiveCompare(typed(other)) == .orderedSame
    }
}

/// Gmail's app password: where it is made, and how it is typed.
public enum GmailPassword {
    public static let twoStepPage = "https://myaccount.google.com/signinoptions/two-step-verification"
    public static let passwordPage = "https://myaccount.google.com/apppasswords"

    public static func isGmail(imapHost: String) -> Bool {
        imapHost.trimmingCharacters(in: .whitespaces).lowercased() == "imap.gmail.com"
    }

    /// Google shows an app password in four groups of four letters: the spaces are only there to read it.
    public static func typed(_ password: String, imapHost: String) -> String {
        guard isGmail(imapHost: imapHost) else { return password }
        let groups = password.split(whereSeparator: \.isWhitespace)
        let letters = groups.allSatisfy { group in
            group.count == 4 && group.allSatisfy { $0.isASCII && $0.isLetter }
        }
        return groups.count == 4 && letters ? groups.joined() : password
    }
}

/// The page where the code is typed comes from the server: it is opened only when it is really Microsoft's.
public enum MicrosoftPage {
    private static let domains = ["microsoft.com", "microsoftonline.com", "live.com"]
    /// The settings of an Outlook.com mailbox.
    public static let outlook = "https://outlook.live.com/mail/"

    /// `text` as a link: https, on one of Microsoft's domains or under it, without a user name or a port. The host is
    /// read from the text itself, so that two parsers cannot disagree on it. Nil for anything else.
    public static func url(_ text: String) -> URL? {
        let scheme = "https://"
        guard text.utf8.count <= 2048, text.lowercased().hasPrefix(scheme),
            text.utf8.allSatisfy({ $0 > 0x20 && $0 < 0x7F && $0 != UInt8(ascii: "\\") })
        else { return nil }
        let host = text.dropFirst(scheme.count).prefix { $0 != "/" && $0 != "?" && $0 != "#" }.lowercased()
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.allSatisfy({ label in
            !label.isEmpty && label.utf8.allSatisfy { (0x61...0x7A).contains($0) || (0x30...0x39).contains($0) || $0 == 0x2D }
        }), domains.contains(where: { host == $0 || host.hasSuffix("." + $0) }), let url = URL(string: text),
            url.scheme?.lowercased() == "https", url.host?.lowercased() == host, url.user == nil, url.password == nil,
            url.port == nil
        else { return nil }
        return url
    }
}
