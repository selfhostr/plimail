import Foundation
import Testing

@testable import PlimailKit

@Suite struct TranslatedTests {
    @Test func aSentenceComesInTheLanguageOfTheAppFrenchByDefault() {
        let line = MailWarning.senderNotConfirmed
        #expect(line.text(in: "fr-CH") == "Le serveur n'a pas pu confirmer que ce mail vient bien de cette adresse.")
        #expect(line.text(in: "de-CH") == line.de)
        #expect(line.text(in: "it") == line.it)
        #expect(line.text(in: "en-GB") == line.en)
        #expect(line.text(in: "pt") == line.fr)
    }
}
