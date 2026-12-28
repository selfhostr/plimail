import Foundation
import Testing

@testable import PlimailKit

@Suite struct AttachmentFileTests {
    private func attachment(_ filename: String, _ type: String, part: String = "2") -> PlimailKit.Attachment {
        PlimailKit.Attachment(part: part, filename: filename, type: type, size: 10)
    }

    private let pdf = Data("%PDF-1.7\n".utf8)

    @Test func aNameWithoutExtensionGetsOneFromTheMimeType() {
        #expect(AttachmentFile.name(for: attachment("Facture", "application/pdf"), data: pdf) == "Facture.pdf")
    }

    @Test func anOctetStreamPartIsRecognisedByItsBytes() {
        #expect(AttachmentFile.name(for: attachment("Facture", "application/octet-stream"), data: pdf) == "Facture.pdf")
        #expect(AttachmentFile.name(for: attachment("", ""), data: pdf) == "piece-jointe.pdf")
    }

    // These need the system to know the extension: Apple only.
    #if canImport(UniformTypeIdentifiers)
    @Test func aKnownExtensionIsKept() {
        #expect(AttachmentFile.name(for: attachment("Devis 2026.pdf", "application/pdf"), data: pdf) == "Devis 2026.pdf")
    }

    @Test func pathSeparatorsAreRemoved() {
        #expect(AttachmentFile.name(for: attachment("../a/b.pdf", "application/pdf"), data: pdf) == "_a_b.pdf")
    }
    #endif

    @Test func twoPartsOfOneNameDoNotOverwriteEachOther() throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let first = try AttachmentFile.write(Data("a".utf8), for: attachment("x.txt", "text/plain", part: "2"), messageId: "m", in: directory)
        let second = try AttachmentFile.write(Data("b".utf8), for: attachment("x.txt", "text/plain", part: "3"), messageId: "m", in: directory)
        #expect(first != second)
        #expect(try Data(contentsOf: first) == Data("a".utf8))
        #expect(try Data(contentsOf: second) == Data("b".utf8))
    }

    @Test func theCopiesGoWithTheirPreviewAndAtTheNextLaunch() throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let first = try AttachmentFile.writeChatFile(Data("a".utf8), named: "x.txt", id: "1", in: directory)
        let second = try AttachmentFile.writeChatFile(Data("b".utf8), named: "../x.txt", id: "2", in: directory)
        #expect(second.lastPathComponent == ".._x.txt")
        AttachmentFile.remove(first)
        #expect(!FileManager.default.fileExists(atPath: first.path) && FileManager.default.fileExists(atPath: second.path))
        let voice = directory.appending(path: "voice-1.m4a")
        let other = directory.appending(path: "autre.m4a")
        try Data("v".utf8).write(to: voice)
        try Data("o".utf8).write(to: other)
        AttachmentFile.removeCopies(in: directory)
        #expect(!FileManager.default.fileExists(atPath: second.path) && !FileManager.default.fileExists(atPath: voice.path))
        #expect(FileManager.default.fileExists(atPath: other.path), "only what Plimail wrote")
    }
}
