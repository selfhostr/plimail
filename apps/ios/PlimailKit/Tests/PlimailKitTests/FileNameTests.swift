import Foundation
import Testing

@testable import PlimailKit

@Suite struct FileNameTests {
    @Test func aNameThatTurnsItsTextAroundShowsItsRealExtension() throws {
        #expect(FileNames.shown("facture\u{202E}fdp.html") == "facturefdp.html")
        #expect(FileNames.shown("\u{2066}a\u{2069}\u{0007}.pdf") == "a.pdf")
        #expect(FileNames.shown("\u{202E}") == "fichier")
        #expect(FileNames.shown("été 👨‍👩‍👧.jpg") == "été 👨‍👩‍👧.jpg")
        let json = #"{"id":"f","filename":"facture\u202Efdp.html","contentType":"text/html","size":3,"inline":false,"url":"/x"}"#
        #expect(try JSONDecoder().decode(ChatAttachment.self, from: Data(json.utf8)).filename == "facturefdp.html")
    }
}
