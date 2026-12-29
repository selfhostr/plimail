import Foundation
import Testing

@testable import PlimailKit

@Suite struct TranslatedTests {
    @Test func aSentenceComesInTheLanguageOfTheAppEnglishByDefault() {
        let line = MailWarning.senderNotConfirmed
        #expect(line.text(in: "fr-CH") == "Le serveur n'a pas pu confirmer que ce mail vient bien de cette adresse.")
        #expect(line.text(in: "de-CH") == line.de)
        #expect(line.text(in: "it") == line.it)
        #expect(line.text(in: "en-GB") == line.en)
        #expect(line.text(in: "pt") == line.en)
    }

    @Test func theLanguageSentToTheServerIsOneOfTheFourEnglishByDefault() {
        #expect(AppLanguage.code(of: "de-CH") == "de")
        #expect(AppLanguage.code(of: "IT") == "it")
        #expect(AppLanguage.code(of: "en-GB") == "en")
        #expect(AppLanguage.code(of: "fr-CA") == "fr")
        #expect(AppLanguage.code(of: "pt-BR") == "en")
        #expect(AppLanguage.code(of: "") == "en")
    }

    @Test func aPhoneThatSpeaksNoneOfTheFourAsksTheServerForEnglish() {
        #expect(AppLanguage.requestHeader(preferred: ["es-ES", "pt-BR"]) == "en")
        #expect(AppLanguage.requestHeader(preferred: ["es-ES", "fr-CH"]) == nil)
        #expect(AppLanguage.requestHeader(preferred: ["de-CH"]) == nil)
    }
}
