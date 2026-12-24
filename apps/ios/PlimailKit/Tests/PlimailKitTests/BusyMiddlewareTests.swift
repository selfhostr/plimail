import Foundation
import HTTPTypes
import OpenAPIRuntime
import Testing

@testable import PlimailKit

@Suite struct BusyServer {
    private final class Log: @unchecked Sendable {
        private let lock = NSLock()
        private var pauses: [Double] = []
        private var asked = 0
        func slept(_ seconds: Double) { lock.withLock { pauses.append(seconds) } }
        /// The number of this request, from 0.
        func next() -> Int { lock.withLock { asked += 1; return asked - 1 } }
        var state: (pauses: [Double], asked: Int) { lock.withLock { (pauses, asked) } }
    }

    private func ask(_ method: HTTPRequest.Method, _ answers: [(Int, String)]) async throws -> (Int, String, [Double], Int) {
        let log = Log()
        let busy = BusyMiddleware { log.slept($0) }
        let url = try #require(URL(string: "https://mail.example.org"))
        let (response, body) = try await busy.intercept(
            HTTPRequest(method: method, scheme: nil, authority: nil, path: "/api/x"), body: nil, baseURL: url, operationID: "x"
        ) { _, _, _ in
            let (status, json) = answers[min(log.next(), answers.count - 1)]
            return (HTTPResponse(status: .init(code: status), headerFields: [.retryAfter: "4"]), HTTPBody(json))
        }
        let text = try await String(collecting: #require(body), upTo: 1000)
        return (response.status.code, text, log.state.pauses, log.state.asked)
    }

    private let full = (503, #"{"error":"busy","code":"server_busy"}"#)

    @Test func aReadIsAskedAgainTwiceAtMost() async throws {
        let once = try await ask(.get, [full, (200, "[1]")])
        #expect(once.0 == 200 && once.1 == "[1]" && once.3 == 2)
        #expect(once.2.count == 1 && (4.0...5.6).contains(once.2[0]))
        let always = try await ask(.get, [full])
        #expect(always.0 == 503 && always.3 == 3 && always.1.contains("server_busy"))
    }

    @Test func aWriteAndAnyOther503AreLeftAlone() async throws {
        #expect(try await ask(.post, [full]).3 == 1)
        let off = try await ask(.get, [(503, #"{"error":"off","code":"smtp_disabled"}"#)])
        #expect(off.3 == 1 && off.1.contains("smtp_disabled"), "the answer is still there to read")
    }

    @Test func theWaitIsBounded() {
        #expect(BusyMiddleware.wait("7") == 7 && BusyMiddleware.wait("600") == 15)
        #expect(BusyMiddleware.wait(nil) == 5 && BusyMiddleware.wait("soon") == 5 && BusyMiddleware.wait("-1") == 5)
    }
}
