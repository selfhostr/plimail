public import Foundation

/// A contact as the phone's copy holds it (specs/mobile-phone-contacts.md): what the phone shows, and nothing else. No note, no
/// category, no trace of who was written to.
public struct PhoneContact: Codable, Sendable, Equatable {
    /// An address or a number, with the kinds its card gave it (`home`, `work`, `cell`...).
    public struct Value: Codable, Sendable, Equatable {
        public var value: String
        public var kinds: [String]

        public init(_ value: String, kinds: [String] = []) {
            self.value = value
            self.kinds = kinds
        }
    }

    public struct Address: Codable, Sendable, Equatable {
        public var street: String
        public var city: String
        public var region: String
        public var postalCode: String
        public var country: String
        public var kinds: [String]

        public init(
            street: String = "", city: String = "", region: String = "", postalCode: String = "", country: String = "",
            kinds: [String] = []
        ) {
            self.street = street
            self.city = city
            self.region = region
            self.postalCode = postalCode
            self.country = country
            self.kinds = kinds
        }
    }

    public var prefix = ""
    public var given = ""
    public var middle = ""
    public var family = ""
    public var suffix = ""
    public var organization = ""
    public var emails: [Value] = []
    public var phones: [Value] = []
    public var addresses: [Address] = []
    /// `YYYY-MM-DD`, or `--MM-DD` without the year.
    public var birthday: String?
    /// The file of the small photo beside the copy, named by the app.
    public var photo: String?

    public init() {}

    /// A name in one piece. Two words are a first and a last name, so that the phone sorts and shows them in the order its owner
    /// chose; anything longer stays whole, never cut at the wrong place.
    public mutating func setFullName(_ text: String) {
        let words = text.split(whereSeparator: \.isWhitespace).map(String.init)
        if words.count == 2 {
            given = words[0]
            family = words[1]
        } else {
            given = words.joined(separator: " ")
        }
    }

    public var fullName: String {
        [prefix, given, middle, family, suffix].filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// Nothing the phone could show or call.
    public var isEmpty: Bool { fullName.isEmpty && organization.isEmpty && emails.isEmpty && phones.isEmpty }

    /// Year (nil without one), month and day.
    public var birthdayParts: (year: Int?, month: Int, day: Int)? {
        guard let birthday else { return nil }
        let yearless = birthday.hasPrefix("--")
        let digits = (yearless ? String(birthday.dropFirst(2)) : birthday).split(separator: "-").map { Int($0) }
        guard digits.count == (yearless ? 2 : 3), !digits.contains(nil) else { return nil }
        let numbers = digits.compactMap { $0 }
        let month = numbers[numbers.count - 2]
        let day = numbers[numbers.count - 1]
        guard (1...12).contains(month), (1...31).contains(day) else { return nil }
        return (yearless ? nil : numbers[0], month, day)
    }
}

/// What a list of contacts leaves out, read contact by contact.
public struct PhoneContactDetails: Sendable, Equatable {
    public var addresses: [PhoneContact.Address]
    public var birthday: String?
    /// A small JPEG.
    public var photo: Data?

    public init(addresses: [PhoneContact.Address] = [], birthday: String? = nil, photo: Data? = nil) {
        self.addresses = addresses
        self.birthday = birthday
        self.photo = photo
    }
}

/// An address book the person can show in the phone or not.
public struct PhoneBook: Codable, Sendable, Equatable, Identifiable {
    /// The contacts added in Plimail itself, which are in no account's address book.
    public static let ownId = "plimail"

    public var id: String
    public var name: String
    public var account: String

    public init(id: String, name: String, account: String) {
        self.id = id
        self.name = name
        self.account = account
    }
}

/// A row of a book's list. `version` changes when the server's contact does: its details are then read again.
public struct PhoneContactItem: Sendable, Equatable {
    public var id: String
    public var version: String
    public var contact: PhoneContact

    public init(id: String, version: String, contact: PhoneContact) {
        self.id = id
        self.version = version
        self.contact = contact
    }
}
