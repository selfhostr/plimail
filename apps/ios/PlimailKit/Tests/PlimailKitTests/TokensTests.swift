import Foundation
import PlimailKit
import Testing

/// `Tokens.swift` against `packages/tokens/src/tokens.ts`, the source of the colours.
@Suite struct Tokens {
    private static func palette(_ name: String) throws -> [String: String] {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()  // PlimailKit
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()  // repo root
            .appendingPathComponent("packages/tokens/src/tokens.ts")
        let source = try String(contentsOf: file, encoding: .utf8)
        let start = try #require(source.range(of: "export const \(name)"))
        let block = source[start.upperBound...].prefix { $0 != "}" }
        var colors: [String: String] = [:]
        for line in block.split(separator: "\n") {
            let parts = line.split(separator: ":", maxSplits: 1)
            guard parts.count == 2, let hex = parts[1].firstMatch(of: /#[0-9a-fA-F]{6}/) else { continue }
            colors[parts[0].trimmingCharacters(in: .whitespaces)] = String(hex.output).lowercased()
        }
        return colors
    }

    @Test func darkMatchesTheWebTokens() throws {
        let web = try Self.palette("color ")
        #expect(Set(web.keys) == Set(ColorToken.allCases.map(\.rawValue)))
        for token in ColorToken.allCases { #expect(web[token.rawValue] == token.dark, "\(token)") }
    }

    @Test func lightMatchesTheWebTokens() throws {
        let web = try Self.palette("colorLight")
        #expect(Set(web.keys) == Set(ColorToken.allCases.map(\.rawValue)))
        for token in ColorToken.allCases { #expect(web[token.rawValue] == token.light, "\(token)") }
    }
}
