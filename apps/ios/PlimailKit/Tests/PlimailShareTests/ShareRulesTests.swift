import Foundation
import Testing

@testable import PlimailShare

@Suite struct ShareNames {
    @Test func aNameIsNeverAPath() {
        #expect(ShareName.clean("../../etc/passwd", contentType: "text/plain") == "passwd.txt")
        #expect(ShareName.clean(#"C:\Users\x\devis.pdf"#, contentType: "application/pdf") == "devis.pdf")
        #expect(ShareName.clean("..", contentType: "image/png") == "fichier.png")
        #expect(ShareName.clean(".htaccess", contentType: ShareType.unknown) == "htaccess")
        #expect(ShareName.clean(nil, contentType: "image/jpeg") == "fichier.jpg")
        #expect(ShareName.clean("a/", contentType: ShareType.unknown) == "a")
    }

    @Test func hiddenCharactersGo() {
        #expect(ShareName.clean("photo\u{202E}gpj.exe", contentType: ShareType.unknown) == "photogpj.exe")
        #expect(ShareName.clean("a\r\nX-Evil: 1\u{0}.pdf", contentType: "application/pdf") == "aX-Evil_ 1.pdf")
        #expect(ShareName.clean("Été 👩‍🚀.pdf", contentType: "application/pdf") == "Été 👩‍🚀.pdf")
    }

    @Test func aLongNameKeepsItsExtension() {
        let name = ShareName.clean(String(repeating: "é", count: 400) + ".pdf", contentType: "application/pdf")
        #expect(name.utf16.count == ShareName.maxLength && name.hasSuffix("é.pdf"))
    }

    @Test func twoFilesOfOneNameAreTold() {
        #expect(ShareName.unique(["a.jpg", "A.jpg", "a.jpg", "b"]) == ["a.jpg", "A 2.jpg", "a 3.jpg", "b"])
    }
}

@Suite struct ShareTypes {
    private func head(_ text: String) -> Data { Data(text.utf8) }

    @Test func theBytesWinOverTheClaim() {
        #expect(ShareType.resolve(declared: "text/plain", head: head("%PDF-1.7 ...")) == "application/pdf")
        #expect(ShareType.resolve(declared: "image/png", head: Data([0xFF, 0xD8, 0xFF, 0xE0])) == "image/jpeg")
        #expect(ShareType.resolve(declared: "image/png", head: head("<html>")) == ShareType.unknown)
        #expect(ShareType.resolve(declared: "application/pdf", head: Data()) == ShareType.unknown)
        #expect(ShareType.resolve(declared: nil, head: head("....ftypheic")) == "image/heic")
        #expect(ShareType.resolve(declared: nil, head: head("....ftypqt  ")) == "video/quicktime")
    }

    @Test func aContainerKeepsItsClaim() {
        let zip = Data([0x50, 0x4B, 0x03, 0x04, 0])
        let word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        #expect(ShareType.resolve(declared: word, head: zip) == word)
        #expect(ShareType.resolve(declared: "image/png", head: zip) == "application/zip")
        #expect(ShareType.resolve(declared: "audio/x-m4a", head: head("....ftypM4A ")) == "audio/x-m4a")
    }

    @Test func aMalformedClaimIsNotSent() {
        #expect(ShareType.resolve(declared: "text/csv; charset=utf-8", head: head("a,b")) == "text/csv")
        #expect(ShareType.resolve(declared: "text/plain\r\nX-Evil: 1", head: head("a")) == ShareType.unknown)
        #expect(ShareType.resolve(declared: "nonsense", head: head("a")) == ShareType.unknown)
    }
}

@Suite struct ShareLinksAndTexts {
    @Test func onlyWebAddressesAreLinks() {
        #expect(SharedLink.web(" https://example.org/a?b=1 ") == "https://example.org/a?b=1")
        #expect(SharedLink.web("HTTP://example.org") == "HTTP://example.org")
        for other in ["javascript:alert(1)", "file:///etc/passwd", "mailto:a@b.ch", "https://", "plimail-widget://agenda", "exemple", "https://a b"] {
            #expect(SharedLink.web(other) == nil, "\(other)")
        }
        #expect(SharedLink.text("tel:+41790000000") == "tel:+41790000000")
        #expect(SharedLink.text("file:///private/var/x") == nil)
    }

    @Test func kinds() {
        #expect(ShareItemKind.of(fileURL: true, media: false, url: true, plainText: true, data: true) == .file)
        #expect(ShareItemKind.of(fileURL: false, media: true, url: false, plainText: false, data: true) == .file)
        #expect(ShareItemKind.of(fileURL: false, media: false, url: true, plainText: true, data: true) == .link)
        #expect(ShareItemKind.of(fileURL: false, media: false, url: false, plainText: true, data: true) == .text)
        #expect(ShareItemKind.of(fileURL: false, media: false, url: false, plainText: false, data: true) == .file)
        #expect(ShareItemKind.of(fileURL: false, media: false, url: false, plainText: false, data: false) == .unsupported)
    }

    @Test func theEdgesAndTheLengthOfTheServer() {
        #expect(ShareText.clean("\u{FEFF} \u{A0}a\u{FEFF}b\u{FEFF}\n\u{FEFF}") == "a\u{FEFF}b")
        let title = ShareText.title(String(repeating: "👩‍🚀", count: 200)) ?? ""
        #expect(title.utf16.count == 200 && title.allSatisfy { $0 == "👩‍🚀" })
    }

    @Test func thePageTitle() {
        #expect(ShareText.pageTitle(title: "  A\r\nBcc: x@y.z ", text: nil, hasLink: false) == "A Bcc: x@y.z")
        #expect(ShareText.pageTitle(title: nil, text: "Le Temps", hasLink: true) == "Le Temps")
        #expect(ShareText.pageTitle(title: nil, text: "Le Temps", hasLink: false) == nil)
        #expect(ShareText.pageTitle(title: nil, text: "un\ndeux", hasLink: true) == nil)
        #expect(ShareText.pageTitle(title: "", text: "https://example.org", hasLink: true) == nil)
    }
}

@Suite struct ShareJobs {
    private func job(_ files: [Int] = [], note: String = "", texts: [String] = [], links: [String] = [], title: String? = nil) -> ShareJob {
        ShareJob(
            createdAt: .now, owner: "o", destination: .mail, note: note, title: title, texts: texts, links: links,
            files: files.map { .init(name: "f", contentType: "a/b", size: $0) })
    }

    @Test func theDraft() {
        let made = job(note: "Regarde\r\n", texts: ["Un titre https://a.ch/x"], links: ["https://a.ch/x", "https://b.ch"], title: "Un\ntitre")
        #expect(made.text == "Regarde\n\nUn titre https://a.ch/x\n\nhttps://b.ch")
        #expect(made.subject == "Un titre" && made.postTitle == "Un titre")
        #expect(job(note: "Première\nseconde").postTitle == "Première")
        #expect(job([1]).postTitle == "f" && job([1]).subject.isEmpty)
    }

    @Test func theLimits() {
        let chat = ShareJob.Destination.conversation("c")
        #expect(job().problem(to: .mail, chatFileBytes: nil) == .empty)
        #expect(job(Array(repeating: 1, count: 11)).problem(to: chat, chatFileBytes: 5) == .tooManyFiles(10))
        #expect(job([5]).problem(to: chat, chatFileBytes: 5) == nil)
        #expect(job([6]).problem(to: chat, chatFileBytes: 5) == .fileTooLarge("f", 5))
        // A mail counts its files together, and the chat's limit is not its own.
        #expect(job([13 << 20, 13 << 20]).problem(to: chat, chatFileBytes: 25 << 20) == nil)
        #expect(job([13 << 20, 13 << 20]).problem(to: .mail, chatFileBytes: 1) == .mailTooLarge(25 << 20))
        let long = job(note: String(repeating: "a", count: 4001))
        #expect(long.problem(to: chat, chatFileBytes: nil) == .textTooLong(4000))
        #expect(long.problem(to: .mail, chatFileBytes: nil) == nil && long.problem(to: .undecided, chatFileBytes: nil) == nil)
    }

    @Test func whenItIsTriedAgain() {
        let now = Date.now
        var waiting = job([1])
        #expect(!ShareRetry.isDue(waiting, at: now, nudged: true))
        waiting.destination = .person("u")
        #expect(ShareRetry.isDue(waiting, at: now, nudged: false))
        waiting.failure = .server
        waiting.nextTry = now.addingTimeInterval(5)
        #expect(!ShareRetry.isDue(waiting, at: now, nudged: false) && ShareRetry.isDue(waiting, at: now, nudged: true))
        waiting.failure = .unsure
        #expect(!ShareRetry.isDue(waiting, at: now.addingTimeInterval(60), nudged: true))
        waiting.failure = .signedOut
        #expect(ShareRetry.isDue(waiting, at: now, nudged: true) && !ShareRetry.isDue(waiting, at: .distantFuture, nudged: false))
        waiting.failure = nil
        #expect(!ShareRetry.isDue(waiting, at: now.addingTimeInterval(25 * 3600), nudged: true))
        #expect([1, 2, 5, 50].map(ShareRetry.delay) == [5, 15, 900, 900])
    }
}

@Suite struct ShareSearching {
    private let places: [ShareDirectory.Place] = [
        .init(destination: .conversation("1"), name: "general", isPerson: false, lastAt: Date(timeIntervalSince1970: 10)),
        .init(destination: .person("2"), name: "Zoé Clerc", isPerson: true, alias: "zclerc"),
        .init(destination: .conversation("3"), name: "Élodie Général", isPerson: true, alias: "egeneral", lastAt: Date(timeIntervalSince1970: 20)),
        .init(destination: .conversation("4"), name: "archives", isPerson: false, lastAt: Date(timeIntervalSince1970: 30), isHidden: true),
        .init(destination: .person("5"), name: "Alain", isPerson: true, alias: "al"),
    ]

    @Test func recentFirstThenByName() {
        #expect(ShareSearch.ordered(places).map(\.name) == ["archives", "Élodie Général", "general", "Alain", "Zoé Clerc"])
    }

    @Test func search() {
        func found(_ query: String) -> [String] { ShareSearch.matching(query, in: ShareSearch.ordered(places)).map(\.name) }
        #expect(found("  ") == ["Élodie Général", "general", "Alain", "Zoé Clerc"])
        #expect(found("general") == ["general", "Élodie Général"])
        #expect(found("#gen") == ["general", "Élodie Général"])
        #expect(found("clerc zoe") == ["Zoé Clerc"])
        #expect(found("zcl") == ["Zoé Clerc"])
        #expect(found("arch") == ["archives"])
        #expect(found("inconnu").isEmpty)
    }

    @Test func aLockedAccountHasNoName() throws {
        let locked = ShareDirectory(owner: "o", isLocked: true, hasChat: true, maxFileBytes: 5, places: places)
        #expect(locked.places.isEmpty)
        #expect(!String(decoding: try JSONEncoder().encode(locked), as: UTF8.self).contains("general"))
    }
}
