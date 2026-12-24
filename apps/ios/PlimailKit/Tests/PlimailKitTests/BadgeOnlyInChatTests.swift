import Foundation
import Testing

/// The badge around an avatar belongs to the Messagerie alone (Noé's decision): no mail, contact, setting or account
/// avatar wears one. The views are in the app target, which the package cannot link, so this reads their source.
@Suite struct BadgeOnlyInChat {
    private var appSources: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Plimail")
    }

    private func source(_ name: String) throws -> String {
        try String(contentsOf: appSources.appendingPathComponent(name), encoding: .utf8)
    }

    @Test func noAvatarOfAMailWearsABadge() throws {
        for file in ["InboxView.swift", "ReadView.swift", "ConversationReader.swift", "ConversationViews.swift"] {
            let text = try source(file)
            #expect(!text.contains(".decorated("), "\(file) puts a badge on an avatar")
            #expect(!text.contains("decorationAddress"), "\(file) still looks a badge up by mail address")
        }
    }

    @Test func onlyTheChatPersonAndThePickerDrawABadge() throws {
        let files = try FileManager.default.contentsOfDirectory(atPath: appSources.path).filter { $0.hasSuffix(".swift") }
        let drawing = try files.filter { try source($0).contains(".decorated(") }.sorted()
        #expect(drawing == ["ChatMedia.swift", "DecorationPicker.swift"], "\(drawing)")
    }

    @Test func theChatPersonShowsOneOnlyWhereThePhotoShows() throws {
        #expect(try source("ChatMedia.swift").contains(".decorated(userId: showsPhoto ? userId : nil"))
    }
}
