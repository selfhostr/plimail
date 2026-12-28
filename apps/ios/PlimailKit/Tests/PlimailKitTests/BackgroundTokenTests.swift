import Foundation
import PlimailKitTesting
import Testing

@testable import PlimailKit

/// Work done in the background (a silent push, a background refresh) never renews the device token: only the app on the
/// screen does, so a forgotten phone loses its access when the token runs out, even if it downloads mail.
@Suite struct BackgroundTokenRenewal {
    private func appSource(_ name: String) throws -> String {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Plimail")
        return try String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8)
    }

    @Test func aWholeDownloadPassNeverAsksForANewToken() async throws {
        let transport = FixtureTransport()
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("bg-\(UUID().uuidString)")
        defer { MailCache.purge(root: dir) }
        let cache = MailCache(root: dir, serverURL: URL(string: "https://mail.example.org")!, userId: "u")
        _ = await OfflineKeeper(source: client.offlineSource, cache: cache).run(conditions: OfflineConditions())
        #expect(!transport.requests.isEmpty)
        #expect(!transport.requests.contains { $0.path?.contains("device-refresh") == true })
    }

    @Test func theRenewalWaitsForTheAppToBeOnScreen() throws {
        let model = try appSource("AppModel.swift")
        let renew = try #require(model.range(of: "func refreshIfDue() async {"))
        let body = String(model[renew.upperBound...].prefix(900))
        #expect(body.contains("guard onScreen() else { return }"))
        #expect(body.contains("refreshDeviceToken"))
        let guardAt = try #require(body.range(of: "guard onScreen()")).lowerBound
        let callAt = try #require(body.range(of: "refreshDeviceToken")).lowerBound
        #expect(guardAt < callAt)
        // Nothing of the background path renews on its own.
        for file in ["OfflineKeep.swift", "Push.swift"] {
            let text = try appSource(file)
            #expect(!text.contains("refreshDeviceToken") && !text.contains("refreshIfDue"), "\(file)")
        }
    }
}
