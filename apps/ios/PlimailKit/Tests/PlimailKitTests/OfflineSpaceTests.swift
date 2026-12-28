import Foundation
import Testing

@testable import PlimailKit

/// Measures what thirty days of mail take on the phone: 20 mails a day (600), a 15 KB HTML body and a 3 KB text each,
/// and a 400 KB PDF on one in ten. Prints the figures; fails only if it goes past the 500 MB the spec allows.
@Suite struct OfflineSpace {
    @Test func thirtyDaysOfMailStayFarUnderTheLimit() async {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("space-\(UUID().uuidString)")
        defer { MailCache.purge(root: dir) }
        let cache = MailCache(root: dir, serverURL: URL(string: "https://mail.example.org")!, userId: "u")
        let html = "<p>" + String(repeating: "Bonjour, voici votre billet. ", count: 520) + "</p>"
        let text = String(repeating: "Bonjour, voici votre billet. ", count: 100)
        let pdf = Data((0..<400_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })
        let now = Date.now
        for index in 0..<600 {
            let date = now.addingTimeInterval(-Double(index) * 4_320)  // 600 mails over 30 days
            let detail = MessageDetail(
                id: "m\(index)", accountId: "a", accountEmail: "me@example.org", folder: "INBOX", subject: "Billet \(index)",
                from: MailAddress(name: "Air", email: "air@example.org"), to: [], date: date, isRead: false)
            let attachments = index % 10 == 0
                ? [PlimailKit.Attachment(part: "2", filename: "billet.pdf", type: "application/pdf", size: pdf.count)] : []
            await cache.keep(detail, body: MessageBody(html: html, text: text, attachments: attachments), folder: "INBOX", starred: false)
            if !attachments.isEmpty { await cache.keepAttachment(pdf, messageId: "m\(index)", part: "2", date: date) }
        }
        let used = await cache.usage()
        print("OFFLINE SPACE: 600 mails + 60 PDFs of 400 KB = \(used) bytes (\(used / 1_000_000) MB)")
        #expect(used < 500_000_000)
    }
}
