import Foundation
import Testing

@testable import PlimailKit

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Answers every request with the status and body set before the call.
final class RelayStub: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var body = Data()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(
            url: request.url!, statusCode: Self.status, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@Suite(.serialized) struct PushRelayRegister {
    func relay() -> PushRelay {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RelayStub.self]
        return PushRelay(origin: URL(string: "https://push.example.org")!, session: URLSession(configuration: configuration))
    }

    @Test(arguments: [200, 201])
    func aCreatedRegistrationIsAccepted(status: Int) async throws {
        RelayStub.status = status
        RelayStub.body = Data(#"{"endpoint":"https://push.example.org/push/rt-1","token":"rt-1"}"#.utf8)
        let registration = try await relay().register(apnsToken: "ab", applicationServerKey: "k", sandbox: false)
        #expect(registration == RelayRegistration(endpoint: "https://push.example.org/push/rt-1", token: "rt-1"))
    }

    @Test func aRefusalThrows() async throws {
        RelayStub.status = 400
        RelayStub.body = Data(#"{"error":"bad token"}"#.utf8)
        await #expect(throws: PlimailError.self) {
            try await relay().register(apnsToken: "ab", applicationServerKey: "k", sandbox: false)
        }
    }
}
