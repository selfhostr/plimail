import Foundation
import Testing

@testable import PlimailKit

/// « Le serveur n'a pas pu confirmer que ce mail vient bien de cette adresse. »
@Suite struct SenderWarningTests {
    @Test func theServersWarningOfTheSenderIsReadAndNothingElseIs() {
        let read = { (json: String) in ServerSignals.parse(Data(json.utf8), operationID: "mail_getBody").senderWarning }
        #expect(read(#"{"senderWarning":true}"#) == true)
        #expect(read(#"{"senderWarning":false,"senderFailed":true}"#) == false)
        // A server before it: nothing is known, nothing is said.
        #expect(read(#"{"senderVerified":false,"senderFailed":true}"#) == nil)
        #expect(read(#"{"senderWarning":"true"}"#) == nil)
    }

    @Test func aBodyKeptBeforeTheWarningStillOpensAndANewOneKeepsIt() throws {
        let kept = try JSONEncoder().encode(MessageBody(html: nil, text: "Bonjour", senderWarning: true))
        #expect(try JSONDecoder().decode(MessageBody.self, from: kept).senderWarning == true)
        var json = try #require(try JSONSerialization.jsonObject(with: kept) as? [String: Any])
        json.removeValue(forKey: "senderWarning")
        let old = try JSONDecoder().decode(MessageBody.self, from: JSONSerialization.data(withJSONObject: json))
        #expect(old.senderWarning == nil)
        #expect(old.text == "Bonjour")
    }
}
