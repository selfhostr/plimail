import Foundation
import Testing

@testable import PlimailKit

@Suite struct ServerWithoutEncryption {
    @Test func onlyAServerOnTheNetworkIsAskedAbout() throws {
        let asks = { (text: String) in ServerAddress.isUnencrypted(try ServerAddress.parse(text)) }
        #expect(try asks("http://nas.local"))
        #expect(try asks("http://192.168.1.4:3000"))
        #expect(try asks("http://localhost.evil.test"))
        #expect(try !asks("nas.local"))
        #expect(try !asks("https://mail.example.org"))
        #expect(try !asks("http://localhost:8787"))
        #expect(try !asks("http://127.0.0.1:8787"))
        #expect(try !asks("http://[::1]:8787"))
    }
}
