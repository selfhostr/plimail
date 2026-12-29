import Foundation
import Testing

@testable import PlimailPhoneContacts

private let work = PhoneBook(id: "work", name: "Clients", account: "Bureau")
private let family = PhoneBook(id: "family", name: "Famille", account: "Bureau")

private func item(_ id: String, _ name: String, phone: String? = nil, version: String = "1") -> PhoneContactItem {
    var contact = PhoneContact()
    contact.setFullName(name)
    contact.phones = [PhoneContact.Value(phone ?? "+4100\(id)", kinds: ["cell"])]
    return PhoneContactItem(id: id, version: version, contact: contact)
}

private func copy(_ items: [PhoneContactItem]) -> PhoneContactsCopy {
    var copy = PhoneContactsCopy(owner: "me")
    copy.update(books: [work], lists: ["work": items], unread: [])
    return copy
}

/// What iOS would hold after following the changes from `marker`, `count` at a time.
private func follow(_ held: [String: PhoneContact], _ copy: PhoneContactsCopy, from marker: Data, count: Int) throws
    -> (held: [String: PhoneContact], marker: Data)
{
    var held = held
    var marker = marker
    while true {
        let changes = try copy.changes(since: marker, count: count)
        for (id, contact) in changes.updated { held[id] = contact }
        for id in changes.deleted { held[id] = nil }
        marker = changes.marker
        if !changes.more { return (held, marker) }
    }
}

private func readAll(_ copy: PhoneContactsCopy, count: Int) throws -> (held: [String: PhoneContact], marker: Data) {
    var held: [String: PhoneContact] = [:]
    var marker: Data?
    var offset = 0
    while true {
        let page = try copy.page(marker: marker, offset: offset, count: count)
        for (id, contact) in page.contacts {
            #expect(held[id] == nil, "given once")
            held[id] = contact
        }
        // iOS wants the same marker on every page.
        if let marker { #expect(marker == page.marker) }
        marker = page.marker
        offset += page.contacts.count
        if !page.more { return (held, page.marker) }
    }
}

@Suite struct ReadingTheCopy {
    @Test func everyContactIsGivenOnceWhateverTheSizeOfThePage() throws {
        let copy = copy((1...7).map { item("\($0)", "Personne \($0)") })
        for count in [1, 3, 7, 50] {
            #expect(try readAll(copy, count: count).held == copy.contacts)
        }
    }

    @Test func anEmptyCopyIsOneEmptyPage() throws {
        let page = try PhoneContactsCopy(owner: "me").page(marker: nil, offset: 0, count: 10)
        #expect(page.contacts.isEmpty && !page.more && !page.marker.isEmpty)
    }

    @Test func aCopyWrittenBetweenTwoPagesStartsAgain() throws {
        var copy = copy((1...4).map { item("\($0)", "Personne \($0)") })
        let first = try copy.page(marker: nil, offset: 0, count: 2)
        copy.update(books: [work], lists: ["work": [item("4", "Personne 4")]], unread: [])
        #expect(throws: PhoneContactsCopy.Expired()) { try copy.page(marker: first.marker, offset: 2, count: 2) }
    }
}

@Suite struct Changes {
    @Test func newChangedAndDeletedContactsFollow() throws {
        var copy = copy([item("a", "Anne Roux"), item("b", "Bruno Roux"), item("c", "Chloé Roux")])
        let start = try readAll(copy, count: 2)
        copy.update(
            books: [work], lists: ["work": [item("a", "Anne Roux"), item("b", "Bruno Blanc", version: "2"), item("d", "Dora Roux")]],
            unread: [])
        let changes = try copy.changes(since: start.marker, count: 50)
        #expect(changes.updated.map(\.id) == ["b", "d"])
        #expect(changes.deleted == ["c"])
        #expect(try copy.changes(since: changes.marker, count: 50).updated.isEmpty)
    }

    @Test func batchesOfAnySizeEndOnTheSameContacts() throws {
        var copy = copy((1...9).map { item("\($0)", "Personne \($0)") })
        let start = try readAll(copy, count: 4)
        copy.update(books: [work], lists: ["work": (3...12).map { item("\($0)", "Autre \($0)", version: "2") }], unread: [])
        copy.update(books: [work], lists: ["work": (5...13).map { item("\($0)", "Autre \($0)", version: "2") }], unread: [])
        for count in [1, 2, 5, 100] {
            #expect(try follow(start.held, copy, from: start.marker, count: count).held == copy.contacts)
        }
    }

    @Test func aCopyWrittenBetweenTwoBatchesLosesNothing() throws {
        var copy = copy((1...6).map { item("\($0)", "Personne \($0)") })
        let start = try readAll(copy, count: 50)
        copy.update(books: [work], lists: ["work": (1...6).map { item("\($0)", "Autre \($0)") }], unread: [])
        let first = try copy.changes(since: start.marker, count: 2)
        var held = start.held
        for (id, contact) in first.updated { held[id] = contact }
        // One already given changes again, another goes.
        copy.update(books: [work], lists: ["work": (1...5).map { item("\($0)", $0 == 1 ? "Encore Une" : "Autre \($0)") }], unread: [])
        #expect(try follow(held, copy, from: first.marker, count: 2).held == copy.contacts)
    }

    @Test func theSameListChangesNothing() {
        let items = [item("a", "Anne Roux"), item("b", "Bruno Roux")]
        var copy = copy(items)
        let state = copy.state
        copy.update(books: [work], lists: ["work": items], unread: [])
        #expect(copy.state == state)
    }

    @Test func aPositionInAnErasedCopyIsExpired() throws {
        let marker = try readAll(copy([item("a", "Anne Roux")]), count: 5).marker
        #expect(throws: PhoneContactsCopy.Expired()) { try PhoneContactsCopy(owner: "me").changes(since: marker, count: 5) }
        #expect(throws: PhoneContactsCopy.Expired()) { try PhoneContactsCopy(owner: "me").changes(since: Data("x".utf8), count: 5) }
    }

    @Test func aPhoneAwayForTooManyDeletionsReadsEverythingAgain() throws {
        var copy = copy((0..<6000).map { item("\($0)", "Personne \($0)") })
        let old = try copy.page(marker: nil, offset: 0, count: 1).marker
        copy.update(books: [work], lists: ["work": []], unread: [])
        #expect(copy.deleted.count <= PhoneContactsCopy.deletedLimit)
        #expect(throws: PhoneContactsCopy.Expired()) { try copy.changes(since: old, count: 5) }
        #expect(try readAll(copy, count: 5).held.isEmpty)
    }
}

@Suite struct Books {
    @Test func aBookThatCouldNotBeReadKeepsItsContacts() {
        var copy = PhoneContactsCopy(owner: "me")
        copy.update(books: [work, family], lists: ["work": [item("a", "Anne Roux")], "family": [item("b", "Bruno Roux")]], unread: [])
        copy.update(books: [work, family], lists: ["work": [item("a", "Anne Roux")]], unread: ["family"])
        #expect(copy.contacts.count == 2)
    }

    @Test func aBookThatIsGoneOrHiddenTakesItsContactsAway() {
        var copy = PhoneContactsCopy(owner: "me")
        copy.update(books: [work, family], lists: ["work": [item("a", "Anne Roux")], "family": [item("b", "Bruno Roux")]], unread: [])
        var hidden = copy
        hidden.keepOnly { $0 == "work" }
        #expect(Array(hidden.contacts.keys) == ["a"])
        // The account was removed: the server no longer lists its book.
        copy.update(books: [family], lists: ["family": [item("b", "Bruno Roux")]], unread: [])
        #expect(Array(copy.contacts.keys) == ["b"])
    }

    @Test func onePersonInTwoBooksShowsOnce() {
        var copy = PhoneContactsCopy(owner: "me")
        var richer = item("b", "anne roux", phone: "+41 79 1")
        richer.contact.emails = [PhoneContact.Value("anne@example.net")]
        copy.update(
            books: [work, family],
            lists: ["work": [item("a", "Anne Roux", phone: "+41791")], "family": [richer, item("c", "Anne Roux", phone: "+41792")]],
            unread: [])
        #expect(copy.contacts.keys.sorted() == ["b", "c"], "the fuller card, and the namesake with another number")
    }
}

@Suite struct Details {
    private let details = PhoneContactDetails(addresses: [PhoneContact.Address(city: "Sion")], birthday: "1980-02-03")

    @Test func theyAreReadOnceForEachVersion() {
        var copy = copy([item("a", "Anne Roux")])
        #expect(copy.waitingForDetails().map(\.id) == ["a"])
        copy.setDetails([("a", "1", details, "photo.jpg")])
        #expect(copy.waitingForDetails().isEmpty)
        #expect(copy.contacts["a"]?.photo == "photo.jpg")
        copy.update(books: [work], lists: ["work": [item("a", "Anne Roux")]], unread: [])
        #expect(copy.waitingForDetails().isEmpty, "the same version")
        copy.update(books: [work], lists: ["work": [item("a", "Anne Roux", version: "2")]], unread: [])
        #expect(copy.waitingForDetails().map(\.version) == ["2"])
        #expect(copy.contacts["a"]?.birthday == "1980-02-03", "kept until they are read again")
    }

    /// iOS 26.2 stops the extension on an update of a contact with a photo: it is taken away and given anew.
    @Test func aContactWithAPhotoIsReplacedNeverUpdated() throws {
        var copy = copy([item("a", "Anne Roux"), item("b", "Bruno Roux")])
        var known = Set(try readAll(copy, count: 5).held.keys)
        var marker = try readAll(copy, count: 5).marker
        func follow(_ names: [String]) throws {
            let changes = try copy.changes(since: marker, count: 50)
            #expect(changes.updated.allSatisfy { $0.contact.photo == nil || !known.contains($0.id) })
            known.subtract(changes.deleted)
            known.formUnion(changes.updated.map(\.id))
            marker = changes.marker
            let all = try readAll(copy, count: 5).held
            #expect(known == Set(all.keys))
            #expect(all.values.map(\.fullName).sorted() == names)
        }
        copy.setDetails([("a", "1", details, "photo.jpg"), ("b", "1", details, nil)])
        try follow(["Anne Roux", "Bruno Roux"])
        copy.update(books: [work], lists: ["work": [item("a", "Anne Blanc", version: "2"), item("b", "Bruno Roux")]], unread: [])
        try follow(["Anne Blanc", "Bruno Roux"])
        copy.setDetails([("a", "2", details, nil)])
        try follow(["Anne Blanc", "Bruno Roux"])
        copy.update(books: [work], lists: ["work": []], unread: [])
        try follow([])
    }

    @Test func anAnswerForAnOlderVersionIsLeft() {
        var copy = copy([item("a", "Anne Roux", version: "2")])
        copy.setDetails([("a", "1", details, nil), ("gone", "1", details, nil)])
        #expect(copy.waitingForDetails().map(\.id) == ["a"])
        #expect(copy.contacts.count == 1)
    }
}

@Suite struct Store {
    private func store() -> PhoneContactsStore {
        PhoneContactsStore(folder: FileManager.default.temporaryDirectory.appendingPathComponent("phone-\(UUID().uuidString)"))
    }

    @Test func whatWasWrittenIsRead() throws {
        let store = store()
        defer { store.erase() }
        #expect(try store.load() == nil)
        let turn = store.begin()
        let name = try #require(try store.savePhoto(Data("a".utf8), replacing: nil, turn: turn))
        #expect(try store.savePhoto(Data("a".utf8), replacing: name, turn: turn) == name, "the same picture keeps its name")
        var copy = copy([item("a", "Anne Roux")])
        copy.setDetails([("a", "1", PhoneContactDetails(), name)])
        #expect(try store.save(copy, turn: turn))
        #expect(try store.load() == copy)
        #expect(store.photo(name) == Data("a".utf8))
        copy.keepOnly { _ in false }
        #expect(try store.save(copy, turn: turn))
        #expect(store.photo(name) == nil, "a photo goes with its contact")
    }

    @Test func nothingIsWrittenAfterTheErase() throws {
        let store = store()
        let turn = store.begin()
        #expect(try store.save(copy([item("a", "Anne Roux")]), turn: turn))
        store.erase()
        #expect(try store.load() == nil)
        #expect(try !store.save(copy([item("a", "Anne Roux")]), turn: turn))
        #expect(try store.savePhoto(Data("a".utf8), replacing: nil, turn: turn) == nil)
        #expect(!FileManager.default.fileExists(atPath: store.folder!.path))
    }

    @Test func aCopyThatCannotBeReadIsNotAnEmptyOne() throws {
        let store = store()
        defer { store.erase() }
        #expect(try store.save(copy([]), turn: store.begin()))
        try Data("?".utf8).write(to: store.folder!.appendingPathComponent("contacts.json"))
        #expect(throws: PhoneContactsStore.Unreadable.copy) { try store.load() }
    }
}

@Suite struct Names {
    @Test func twoWordsAreAFirstAndALastName() {
        var contact = PhoneContact()
        contact.setFullName("Camille  Durand")
        #expect(contact.given == "Camille" && contact.family == "Durand")
        contact = PhoneContact()
        contact.setFullName("Jean de la Fontaine")
        #expect(contact.given == "Jean de la Fontaine" && contact.family.isEmpty)
    }

    @Test func birthdays() {
        var contact = PhoneContact()
        contact.birthday = "1980-02-03"
        #expect(contact.birthdayParts?.year == 1980 && contact.birthdayParts?.month == 2 && contact.birthdayParts?.day == 3)
        contact.birthday = "--07-14"
        #expect(contact.birthdayParts?.year == nil && contact.birthdayParts?.month == 7)
        for wrong in ["1980", "1980-13-01", "hier", ""] {
            contact.birthday = wrong
            #expect(contact.birthdayParts == nil)
        }
    }
}

#if canImport(Contacts)
import Contacts

@Suite struct SystemContacts {
    @Test func everyFieldGoesToItsPlace() {
        var contact = PhoneContact()
        contact.given = "Nadia"
        contact.family = "Keller"
        contact.organization = "Atelier Keller"
        contact.emails = [PhoneContact.Value("nadia@example.net", kinds: ["work"])]
        contact.phones = [PhoneContact.Value("+41 27 1", kinds: ["cell"]), PhoneContact.Value("+41 27 2", kinds: ["work", "fax"])]
        contact.addresses = [PhoneContact.Address(street: "Rue du Lac 3", city: "Sion", postalCode: "1950", kinds: ["home"])]
        contact.birthday = "--07-14"
        let system = contact.systemContact(photo: Data([1]))
        #expect(system.contactType == .person && system.familyName == "Keller")
        #expect(system.emailAddresses.first?.label == CNLabelWork)
        #expect(system.phoneNumbers.map(\.label) == [CNLabelPhoneNumberMobile, CNLabelPhoneNumberWorkFax])
        #expect(system.postalAddresses.first?.value.city == "Sion")
        #expect(system.birthday?.year == nil && system.birthday?.day == 14)
        #expect(system.imageData == Data([1]))
    }

    @Test func aCompanyIsACompany() {
        var contact = PhoneContact()
        contact.organization = "Garage du Pont"
        #expect(contact.systemContact(photo: nil).contactType == .organization)
    }

    @Test func aCardsAddressAndBirthday() {
        let details = PhoneContactDetails(
            vCard: "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Lee;Ann;;;\r\nFN:Ann Lee\r\nADR;TYPE=HOME:;;Rue du Lac 3;Sion;VS;1950;Suisse\r\nBDAY:1980-02-03\r\nEND:VCARD\r\n")
        #expect(details.addresses.first?.city == "Sion" && details.addresses.first?.kinds == ["home"])
        #expect(details.birthday == "1980-02-03")
    }
}
#endif
