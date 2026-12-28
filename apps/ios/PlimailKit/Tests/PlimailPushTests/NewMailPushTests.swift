import Foundation
import Testing

@testable import PlimailPush

@Suite struct NewMailPayload {
    private static let account = "A0000000-0000-4000-8000-000000000001"
    private static let message = "b0000000-0000-4000-8000-000000000002"

    private func push(_ extra: String = "", count: Int = 1) -> NewMailPush? {
        NewMailPush.parse(Data("""
            {"v":1,"type":"new_mail","accountId":"\(Self.account)","folder":"INBOX","count":\(count),
             "messageId":"\(Self.message)"\(extra),"later":"ignored"}
            """.utf8))
    }

    @Test func onlyAVersion1NewMailParses() throws {
        #expect(push() != nil)
        #expect(NewMailPush.parse(Data(#"{"v":2,"type":"new_mail"}"#.utf8)) == nil)
        #expect(NewMailPush.parse(Data(#"{"v":1,"type":"calendar","accountId":"a","folder":"f","count":1,"messageId":"m"}"#.utf8)) == nil)
        #expect(NewMailPush.parse(Data("not json".utf8)) == nil)
    }

    @Test func theSenderIsTheTitleAndTheCountGoesUnderIt() throws {
        let shown = MailNotification(try #require(push(#","from":"  Alice  ","subject":"Bonjour""#, count: 2)))
        #expect(shown.title == "Alice")
        #expect(shown.subtitle == "Mail · 2 nouveaux messages")
        #expect(shown.body == "Bonjour")
    }

    @Test func withoutASenderTheCountIsTheTitle() throws {
        #expect(MailNotification(try #require(push(count: 1))).title == "Nouveau message")
        #expect(MailNotification(try #require(push(count: 0))).title == "Nouveau message")
        let three = MailNotification(try #require(push(#","from":" ""#, count: 3)))
        #expect(three.title == "3 nouveaux messages")
        #expect(three.subtitle == "Mail")
    }

    @Test func notificationsOfOneAccountShareAThreadAndOpenTheirMessage() throws {
        let shown = MailNotification(try #require(push(#","unreadCount":-1"#)))
        #expect(shown.threadIdentifier == "account:a0000000-0000-4000-8000-000000000001")
        #expect(shown.badge == 0)
        let link = try #require(shown.link)
        #expect(link.accountId == Self.account.lowercased())
        #expect(link.messageId == Self.message)
        let userInfo: [AnyHashable: Any] = link.userInfo
        #expect(MailLink(userInfo: userInfo) == link)
    }

    @Test func aLinkTakesUUIDsOnly() {
        #expect(MailLink(accountId: Self.account, messageId: "../../auth/logout") == nil)
        #expect(MailLink(accountId: "x", messageId: Self.message) == nil)
        #expect(MailLink(userInfo: ["plimailAccountId": Self.account]) == nil)
        #expect(MailLink(userInfo: ["plimailAccountId": Self.account, "plimailMessageId": 42]) == nil)
    }

    @Test func base64urlRoundTrips() {
        let data = Data([0xfb, 0xff, 0xbf, 0x00, 0x01])
        #expect(Base64URL.encode(data) == "-_-_AAE")
        #expect(Base64URL.decode("-_-_AAE") == data)
        #expect(Base64URL.decode("-_-_AAE=") == data)
        #expect(Base64URL.decode("%%%") == nil)
    }
}
