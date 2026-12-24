import Foundation
import HTTPTypes
internal import OpenAPIRuntime

/// `503 server_busy`: every place the server keeps for this user is taken by slow requests; nothing is off or refused. A read
/// is asked again by itself, twice at most, after the `Retry-After` it gives. Never a write, nor any other 503.
struct BusyMiddleware: ClientMiddleware {
    static let retries = 2
    var pause: @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }

    /// 5 seconds when the server does not say, 15 at most.
    static func wait(_ retryAfter: String?) -> Double {
        guard let asked = retryAfter.flatMap(Double.init), asked > 0 else { return 5 }
        return min(asked, 15)
    }

    func intercept(
        _ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var answer = try await next(request, body, baseURL)
        guard request.method == .get else { return answer }
        for _ in 0..<Self.retries {
            guard answer.0.status.code == 503, let content = answer.1 else { return answer }
            let data = try await Data(collecting: content, upTo: 1 << 20)
            answer.1 = HTTPBody(data)
            guard (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["code"] as? String == "server_busy" else { return answer }
            // A little spread, so that the requests of one screen do not come back together.
            try await pause(Self.wait(answer.0.headerFields[.retryAfter]) * .random(in: 1...1.4))
            answer = try await next(request, body, baseURL)
        }
        return answer
    }
}
