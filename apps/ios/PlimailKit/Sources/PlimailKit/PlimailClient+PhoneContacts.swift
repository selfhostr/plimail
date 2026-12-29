import Foundation
public import PlimailPhoneContacts

/// The contacts for the phone's Contacts: the CardDAV address books of the user's accounts, and the contacts added in Plimail. The
/// addresses only collected from sent mail are not contacts anybody chose: they stay out.
extension PlimailClient: PhoneContactsSource {
    /// A page of `contacts.list`, the most it gives.
    private static let phonePage = 500
    /// The longest side of a kept photo, in pixels: sharp in a list and on a call, a dozen kilobytes.
    private static let phonePhotoSide = 320

    public func phoneBooks() async throws -> [PhoneBook] {
        let books: [PhoneBook] = try await signedIn {
            switch try await client.addressBooksList() {
            case .ok(let ok):
                return try ok.body.json.map { PhoneBook(id: $0.id, name: $0.name, account: $0.accountName) }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
        // Last: of a contact that is in both, the account's is the one shown.
        return books + [PhoneBook(id: PhoneBook.ownId, name: "", account: "")]
    }

    public func phoneContacts(in book: String) async throws -> [PhoneContactItem] {
        if book == PhoneBook.ownId { return try await ownPhoneContacts() }
        return try await signedIn {
            switch try await client.addressBooksListContacts(path: .init(id: book)) {
            case .ok(let ok): return try ok.body.json.contacts.map(PhoneContactItem.init)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    private func ownPhoneContacts() async throws -> [PhoneContactItem] {
        var found: [PhoneContactItem] = []
        while true {
            let input = Operations.ContactsList.Input.Query(limit: Self.phonePage, offset: found.count, isAuto: "false")
            let (page, total): ([PhoneContactItem], Int) = try await signedIn {
                switch try await client.contactsList(query: input) {
                case .ok(let ok):
                    let answer = try ok.body.json
                    return (answer.contacts.map(PhoneContactItem.init), answer.total)
                case .unauthorized: throw PlimailError.unauthorized(nil)
                case let other: throw Self.rejection(other)
                }
            }
            found += page
            if page.isEmpty || found.count >= total { return found }
        }
    }

    public func phoneContactDetails(id: String, in book: String) async throws -> PhoneContactDetails? {
        if book == PhoneBook.ownId { return try await ownPhoneContactDetails(id: id) }
        return try await signedIn {
            switch try await client.addressBooksGetContact(path: .init(id: id)) {
            case .ok(let ok):
                let card = try ok.body.json
                let addresses = card.addresses.map { address in
                    PhoneContact.Address(
                        street: address.street, city: address.city, region: address.region, postalCode: address.postalCode,
                        country: address.country, kinds: address.types)
                }
                return PhoneContactDetails(addresses: addresses, birthday: card.birthday, photo: Self.phonePhoto(card.photo))
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: return try Self.withoutDetails(other)
            }
        }
    }

    private func ownPhoneContactDetails(id: String) async throws -> PhoneContactDetails? {
        try await signedIn {
            switch try await client.contactsGet(path: .init(id: id)) {
            case .ok(let ok):
                let row = try ok.body.json
                var details = PhoneContactDetails()
                #if canImport(Contacts)
                if let card = row.vcard { details = PhoneContactDetails(vCard: card) }
                #endif
                details.photo = Self.phonePhoto(row.photoData)
                return details
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: return try Self.withoutDetails(other)
            }
        }
    }

    /// A contact that is gone, or that the server cannot read, has no details. A busy server ends the pass instead.
    private static func withoutDetails(_ output: Any) throws -> PhoneContactDetails? {
        let refusal = rejection(output)
        if case .rejected(let reason, _) = refusal, reason == "notFound" { return nil }
        throw refusal
    }

    /// The picture of a `data:` URI, made small.
    static func phonePhoto(_ uri: String?) -> Data? {
        guard let uri, uri.hasPrefix("data:image/"), let comma = uri.firstIndex(of: ","),
            let data = Data(base64Encoded: String(uri[uri.index(after: comma)...]), options: .ignoreUnknownCharacters)
        else { return nil }
        #if canImport(ImageIO)
        return BoundedPicture.decode(data, maxSide: phonePhotoSide)?.jpeg()
        #else
        return data
        #endif
    }
}

extension PhoneContactItem {
    init(_ card: Components.Schemas.RemoteContact) {
        var contact = PhoneContact()
        contact.organization = card.organization ?? ""
        contact.emails = card.emails.map { PhoneContact.Value($0.value, kinds: $0.types) }
        contact.phones = card.phones.map { PhoneContact.Value($0.value, kinds: $0.types) }
        if let name = card.name {
            contact.prefix = name.prefixes
            contact.given = name.given
            contact.middle = name.additional
            contact.family = name.family
            contact.suffix = name.suffixes
        }
        if contact.fullName.isEmpty { contact.setName(card.formattedName) }
        self.init(id: card.id, version: card.etag ?? "", contact: contact)
    }

    init(_ row: Components.Schemas.ContactListItem) {
        var contact = PhoneContact()
        contact.organization = row.organization ?? ""
        contact.emails = row.emails.map { PhoneContact.Value($0.value, kinds: [$0._type].compactMap { $0 }) }
        contact.phones = row.phones.map { PhoneContact.Value($0.value, kinds: [$0._type].compactMap { $0 }) }
        contact.given = row.firstName ?? ""
        contact.family = row.lastName ?? ""
        if contact.fullName.isEmpty { contact.setName(row.displayName ?? "") }
        self.init(id: row.id, version: row.etag ?? row.updatedAt, contact: contact)
    }
}

extension PhoneContact {
    /// A server without a name shows the organisation or the address in its place: the phone does that by itself.
    fileprivate mutating func setName(_ text: String) {
        let text = text.trimmingCharacters(in: .whitespaces)
        guard text != organization, !emails.contains(where: { $0.value == text }) else { return }
        setFullName(text)
    }
}
