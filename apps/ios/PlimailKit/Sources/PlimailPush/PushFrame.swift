import Foundation

// What the RFC 8291 layer of a push holds, and which decryption it asks for (specs/api/push.md#post-quantum-layer).
// No CryptoKit here: the choice and the fallbacks are tested on Linux too; XWingPush.swift does the decryption.

/// The plaintext of the RFC 8291 layer: the JSON itself (Android, iOS before 26, an install without an X-Wing key),
/// or that JSON sealed to this install's X-Wing key (packages/push/src/xwing.ts on the instance).
public enum PushFrame: Equatable, Sendable {
    /// A version 1 payload, as `NewMailPush.parse` reads it.
    case json(Data)
    /// X-Wing v1: the 1120-byte encapsulation, then the AES-256-GCM ciphertext of the JSON and its 16-byte tag.
    case xwing(encapsulated: Data, sealed: Data)

    public static let xwingV1: UInt8 = 0x01
    public static let encapsulationSize = 1120
    public static let tagSize = 16
    private static let jsonStart = UInt8(ascii: "{")

    /// Nil for a frame this app does not know (a later version) or one cut short.
    public static func parse(_ plain: Data) -> PushFrame? {
        let bytes = [UInt8](plain)
        switch bytes.first {
        case jsonStart:
            return .json(Data(bytes))
        case xwingV1:
            guard bytes.count >= 1 + encapsulationSize + tagSize else { return nil }
            return .xwing(
                encapsulated: Data(bytes[1..<1 + encapsulationSize]), sealed: Data(bytes[(1 + encapsulationSize)...]))
        default:
            return nil
        }
    }
}

/// Why a push decrypted by RFC 8291 still gives no payload: the notification then says "Nouveau message".
public enum PushOpenFailure: Error, Equatable, Sendable {
    /// Neither JSON nor a frame version this app knows, or a frame cut short.
    case unknownFormat
    /// An X-Wing frame on an install that cannot open one: iOS before 26, or its X-Wing key is gone.
    case xwingUnavailable
    /// The X-Wing layer did not open: another key, or damaged.
    case xwingFailed
}

extension PushFrame {
    /// Opens `.xwing(encapsulated, sealed)` to the JSON; nil where this install has no X-Wing key.
    public typealias XWingOpener = (_ encapsulated: Data, _ sealed: Data) throws -> Data

    /// The JSON a push carries, whichever layer it came in.
    public static func payload(_ plain: Data, openXWing: XWingOpener?) throws(PushOpenFailure) -> Data {
        switch parse(plain) {
        case .json(let json):
            return json
        case .xwing(let encapsulated, let sealed):
            guard let openXWing else { throw .xwingUnavailable }
            do {
                return try openXWing(encapsulated, sealed)
            } catch {
                throw .xwingFailed
            }
        case nil:
            throw .unknownFormat
        }
    }
}
