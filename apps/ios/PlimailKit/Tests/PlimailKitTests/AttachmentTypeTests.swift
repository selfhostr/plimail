import Foundation
import HTTPTypes
import OpenAPIRuntime
import PlimailKitTesting
import Testing

@testable import PlimailKit

/// The fixture server, but a file answers with the type chosen by the test: the real server sends the part's own type
/// (`servedAttachmentType`), not the `application/octet-stream` the contract declares.
private struct TypedFiles: ClientTransport {
    let inner: FixtureTransport
    let type: String?

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        var (response, out) = try await inner.send(request, body: body, baseURL: baseURL, operationID: operationID)
        if operationID == "mail_getAttachment" || operationID == "mail_getImage" {
            if let type { response.headerFields[.contentType] = type } else { response.headerFields[.contentType] = nil }
        }
        return (response, out)
    }
}

@Suite struct AttachmentTypes {
    private func fetch(type: String?) async throws -> Data {
        let transport = TypedFiles(inner: FixtureTransport(), type: type)
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        return try await client.attachment(messageId: "c1a20003-3b4c-4d5e-9f6a-7b8c9d0e1f2a", part: "2")
    }

    @Test(arguments: [
        "application/pdf", "image/jpeg", "application/pdf; name=\"x.pdf\"", "application/octet-stream", "text/plain; charset=utf-8",
    ])
    func theServersTypeIsAccepted(type: String) async throws {
        #expect(try await fetch(type: type) == FixtureTransport.pixel)
    }

    @Test func noTypeAtAllIsAccepted() async throws {
        #expect(try await fetch(type: nil) == FixtureTransport.pixel)
    }
}

extension AttachmentTypes {
    @Test func aFileTooBigSaysSo() async throws {
        let transport = TypedFiles(inner: FixtureTransport(), type: "application/pdf")
        let client = PlimailClient(
            serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore(), transport: transport)
        _ = try await client.login(username: FixtureTransport.username, password: FixtureTransport.password)
        _ = try await client.verifyTOTP(code: FixtureTransport.totpCode)
        await #expect(throws: FileFetchError.tooLarge) {
            _ = try await client.attachment(messageId: "c1a20003-3b4c-4d5e-9f6a-7b8c9d0e1f2a", part: "2", maxBytes: 10)
        }
    }

    @Test func theStatusesAreToldApart() {
        #expect(FileFetchError.from(label: "notFound") == .notFound)
        #expect(FileFetchError.from(label: "payloadTooLarge") == .tooLarge)
        #expect(FileFetchError.from(label: "serviceUnavailable") == .mailServerUnreachable)
        #expect(FileFetchError.from(label: "gatewayTimeout") == .mailServerSlow)
        #expect(FileFetchError.from(label: "undocumented") == .other("undocumented"))
        #expect(FileFetchError.notFound.text != FileFetchError.mailServerUnreachable.text)
    }
}
