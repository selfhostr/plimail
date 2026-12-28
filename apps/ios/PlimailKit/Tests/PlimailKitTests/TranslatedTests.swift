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

    @Test func theLanguageSentToTheServerIsOneOfTheFourFrenchByDefault() {
        #expect(AppLanguage.code(of: "de-CH") == "de")
        #expect(AppLanguage.code(of: "IT") == "it")
        #expect(AppLanguage.code(of: "en-GB") == "en")
        #expect(AppLanguage.code(of: "fr-CA") == "fr")
        #expect(AppLanguage.code(of: "pt-BR") == "fr")
        #expect(AppLanguage.code(of: "") == "fr")
    }
}
