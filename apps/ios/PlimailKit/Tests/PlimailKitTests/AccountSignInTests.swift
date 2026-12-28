import Foundation
import Testing

@testable import PlimailKit

/// Which screen follows the address: the server's `signIn`, never a guess.
@Suite struct AccountSignInTests {
    private func found(_ extra: String, smtp: String = #"{"host":"smtp.example.org","port":587,"tls":"STARTTLS"}"#) throws -> DiscoveredServers {
        try DiscoveredServers.decode(
            Data(
                #"{"source":"mx","domain":"example.org","imap":{"host":"imap.example.org","port":993,"tls":"SSL"},"smtp":\#(smtp),"username":"a@example.org","smtpUsername":null\#(extra)}"#
                    .utf8))
    }

    @Test func theServerSaysWhatComesNext() throws {
        #expect(try found(#","oauth":"microsoft","signIn":"code","microsoftAccount":"personal""#).route == .code)
        #expect(try found(#","oauth":"google","signIn":"password","microsoftAccount":null"#).route == .gmail)
        #expect(try found(#","oauth":"google","signIn":"redirect""#).route == .computer)
        #expect(try found(#","oauth":"microsoft","signIn":"redirect","microsoftAccount":"work""#).route == .computer)
        #expect(try found(#","oauth":null,"signIn":"password""#).route == .form)
        #expect(try found(#","oauth":"microsoft","signIn":"unavailable","microsoftAccount":"work""#).route == .unavailable(personal: false))
        #expect(try found(#","oauth":"microsoft","signIn":"unavailable","microsoftAccount":"personal""#).route == .unavailable(personal: true))
    }

    @Test func anOlderServerKeepsTheForm() throws {
        for oauth in [#""google""#, #""microsoft""#, "null"] {
            let old = try found(#","oauth":\#(oauth),"oauthAvailable":true"#)
            #expect(old.signIn == nil && old.route == .form)
            #expect(old.repairRoute(provider: "microsoft") == .computer)
        }
    }

    @Test func microsoftNeverGetsAPasswordAndAnUnknownWayGoesToTheComputer() throws {
        #expect(try found(#","oauth":"microsoft","signIn":"password","microsoftAccount":"work""#).route == .unavailable(personal: false))
        #expect(try found(#","oauth":"microsoft","signIn":"passkey""#).route == .computer)
    }

    @Test func anAccountIsRepairedTheSameWay() throws {
        #expect(try found(#","oauth":"microsoft","signIn":"code""#).repairRoute(provider: "microsoft") == .code)
        // A personal account opened on an address hosted elsewhere: the account says Microsoft.
        #expect(try found(#","oauth":null,"signIn":"password""#).repairRoute(provider: "microsoft") == .code)
        #expect(try found(#","oauth":"microsoft","signIn":"redirect""#).repairRoute(provider: "microsoft") == .computer)
        #expect(
            try found(#","oauth":"microsoft","signIn":"unavailable","microsoftAccount":"work""#).repairRoute(provider: "microsoft")
                == .unavailable(personal: false))
        #expect(try found(#","oauth":"google","signIn":"redirect""#).repairRoute(provider: "google") == .computer)
        #expect(try found(#","oauth":"google","signIn":"password""#).repairRoute(provider: "google") == .notOffered)
    }

    @Test func theFormIsFilledAndAMissingSmtpIsEmpty() throws {
        let form = try found("").form(email: "a@example.org")
        #expect(form.email == "a@example.org" && form.name == "a@example.org" && form.user.isEmpty && form.password.isEmpty)
        #expect(form.imapHost == "imap.example.org" && form.smtpHost == "smtp.example.org" && form.smtpPort == 587)
        let bare = try found("", smtp: "null").form(email: "b@example.org")
        #expect(bare.smtpHost.isEmpty && bare.user == "a@example.org")
    }

    @Test func anAddressIsReadWithoutItsSpaces() throws {
        for text in [" Alex@Outlook.com ", "Alex@Outlook.com\n", "Alex @Outlook.com", "\u{A0}Alex@\u{200B}Outlook.com\t"] {
            #expect(AccountAddress.typed(text) == "Alex@Outlook.com")
        }
        #expect(AccountAddress.typed("j\u{E9}@ex\u{E9}mple.fr") == "j\u{E9}@ex\u{E9}mple.fr" && AccountAddress.typed("  ").isEmpty)
        #expect(AccountAddress.same("Alex@Outlook.com ", "alex@outlook.com") && !AccountAddress.same("a@b.c", "a@b.d"))
        #expect(try found("").form(email: "A@Example.org").user.isEmpty, "the same address in capitals is not another identifier")
    }

    @Test func anAppPasswordLosesTheSpacesGoogleShows() {
        let typed = { GmailPassword.typed($0, imapHost: " IMAP.gmail.com ") }
        #expect(typed("abcd efgh ijkl mnop") == "abcdefghijklmnop")
        #expect(typed(" abcd\u{A0}efgh\u{A0}ijkl\u{A0}mnop\n") == "abcdefghijklmnop")
        #expect(typed("abcdefghijklmnop") == "abcdefghijklmnop")
        for kept in ["my own pass word", "abcd efgh ijkl", "ab1d efgh ijkl mnop", "abcd efgh ijkl mnop qrst", ""] { #expect(typed(kept) == kept) }
        #expect(GmailPassword.typed("abcd efgh ijkl mnop", imapHost: "imap.example.org") == "abcd efgh ijkl mnop")
    }

    @Test(arguments: [
        "https://www.microsoft.com/link", "https://microsoft.com/devicelogin", "https://login.microsoftonline.com/common/oauth2/deviceauth",
        "https://login.live.com/oauth20_remoteconnect.srf?lc=1036&x=a%20b#top", "HTTPS://WWW.Microsoft.com/link", "https://live.com",
    ])
    func microsoftsPagesOpen(_ link: String) {
        #expect(MicrosoftPage.url(link)?.scheme?.lowercased() == "https")
    }

    @Test(arguments: [
        "", "microsoft.com/link", "http://www.microsoft.com/link", "javascript:alert(1)//https://microsoft.com", "ms-settings://microsoft.com",
        "https://microsoft.com.evil.example/link", "https://evilmicrosoft.com/link", "https://evil.example/microsoft.com",
        "https://evil.example?microsoft.com", "https://evil.example#.microsoft.com", "https://evil.example\\.microsoft.com/link",
        "https://microsoft.com@evil.example/", "https://user@microsoft.com/", "https://user:pw@microsoft.com/", "https://@microsoft.com/",
        "https://evil.example%2f.microsoft.com/", "https://evil.example%23.microsoft.com/", "https://microsoft.com:8443/link",
        "https://microsoft.com:443@evil.example/", "https://microsoft.com./link", "https://.microsoft.com/link", "https://a..microsoft.com/",
        "https:///microsoft.com/link", "https:/microsoft.com/link", "https:microsoft.com", " https://microsoft.com/link",
        "https://microsoft.com/li nk", "https://microsoft.com/\nlink", "https://evil.example\t.microsoft.com/", "https://micros\u{043E}ft.com/link",
        "https://xn--microsft-8zg.com/", "https://microsoft\u{3002}com/link", "https://microsoft.com\u{0}.evil.example/", "https://[::1]/microsoft.com",
        "https://live.com.", "https://alive.com/", "https://microsoft.co/link", "https://evil.example;.microsoft.com/", "https://a_b.microsoft.com/",
    ])
    func anythingElseStaysClosed(_ link: String) {
        #expect(MicrosoftPage.url(link) == nil)
    }

    @Test func anEndlessLinkStaysClosed() {
        #expect(MicrosoftPage.url("https://microsoft.com/" + String(repeating: "a", count: 4000)) == nil)
    }

    @Test func theAppsOwnLinksAreGood() {
        #expect(MicrosoftPage.url(MicrosoftPage.outlook) != nil)
        for page in [GmailPassword.twoStepPage, GmailPassword.passwordPage] { #expect(URL(string: page)?.host() == "myaccount.google.com") }
    }
}
