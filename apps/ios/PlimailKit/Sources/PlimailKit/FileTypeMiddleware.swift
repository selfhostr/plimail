import Foundation
import HTTPTypes
package import OpenAPIRuntime

/// The contract declares every file answer as `application/octet-stream`, but the server sends the part's own type
/// (`application/pdf`, `image/jpeg`, ... `servedAttachmentType`), and the generated client refuses a type it did not
/// expect (`unexpectedContentTypeHeader`). The app wants the bytes whatever their type, so a successful file answer
/// is brought back to the declared one before the client reads it; the real type is not used (the file's name and
/// first bytes decide its extension, `AttachmentFile`).
struct FileTypeMiddleware: ClientMiddleware {
    /// The generated operations that answer with a file.
    static let operations: Set<String> = ["mail_getAttachment", "mail_getImage"]

    func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var (response, responseBody) = try await next(request, body, baseURL)
        if Self.operations.contains(operationID), response.status.code == 200 || response.status.code == 206 {
            response.headerFields[.contentType] = "application/octet-stream"
        }
        return (response, responseBody)
    }
}

/// Why a file could not be fetched, in words that say what is wrong (the answer's status, never the file's name).
public enum FileFetchError: Error, Equatable, Sendable {
    case notFound
    case tooLarge
    case unsupported
    case mailServerUnreachable
    case mailServerSlow
    case other(String)

    /// From the generated answer's case name (`notFound`, `payloadTooLarge`, ...).
    static func from(label: String) -> FileFetchError {
        switch label {
        case "notFound": .notFound
        case "payloadTooLarge", "contentTooLarge": .tooLarge
        case "unsupportedMediaType": .unsupported
        case "serviceUnavailable": .mailServerUnreachable
        case "gatewayTimeout": .mailServerSlow
        default: .other(label)
        }
    }

    public var text: String {
        switch self {
        case .notFound: String(localized: "Ce fichier est introuvable : le message a peut-être été déplacé ou supprimé.", bundle: .module)
        case .tooLarge: String(localized: "Ce fichier est trop volumineux pour être ouvert ici.", bundle: .module)
        case .unsupported: String(localized: "Ce type de fichier ne peut pas être ouvert.", bundle: .module)
        case .mailServerUnreachable: String(localized: "Le serveur de messagerie est injoignable. Réessayez dans un instant.", bundle: .module)
        case .mailServerSlow: String(localized: "Le serveur de messagerie met trop de temps à répondre. Réessayez dans un instant.", bundle: .module)
        case .other: String(localized: "Le fichier n'a pas pu être récupéré.", bundle: .module)
        }
    }

    /// For the app's log: what failed, nothing about the user or the file.
    public var logDescription: String {
        switch self {
        case .other(let label): "fichier refusé: \(label)"
        default: "fichier refusé: \(self)"
        }
    }
}
