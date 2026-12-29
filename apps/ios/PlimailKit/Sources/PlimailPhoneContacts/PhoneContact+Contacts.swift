#if canImport(Contacts)
public import Contacts
public import Foundation

extension PhoneContact {
    /// The contact as iOS takes it.
    public func systemContact(photo: Data?) -> CNMutableContact {
        let contact = CNMutableContact()
        contact.namePrefix = prefix
        contact.givenName = given
        contact.middleName = middle
        contact.familyName = family
        contact.nameSuffix = suffix
        contact.organizationName = organization
        contact.contactType = fullName.isEmpty && !organization.isEmpty ? .organization : .person
        contact.emailAddresses = emails.map { email in
            CNLabeledValue(label: Self.label(email.kinds), value: email.value as NSString)
        }
        contact.phoneNumbers = phones.map { phone in
            CNLabeledValue(label: Self.phoneLabel(phone.kinds), value: CNPhoneNumber(stringValue: phone.value))
        }
        contact.postalAddresses = addresses.map { address in
            CNLabeledValue(label: Self.label(address.kinds), value: address.systemAddress)
        }
        if let parts = birthdayParts {
            var date = DateComponents()
            date.calendar = Calendar(identifier: .gregorian)
            date.year = parts.year
            date.month = parts.month
            date.day = parts.day
            contact.birthday = date
        }
        contact.imageData = photo
        return contact
    }

    static func label(_ kinds: [String]) -> String {
        if kinds.contains("home") { return CNLabelHome }
        if kinds.contains("work") { return CNLabelWork }
        return CNLabelOther
    }

    static func phoneLabel(_ kinds: [String]) -> String {
        if kinds.contains("fax") {
            return kinds.contains("home") ? CNLabelPhoneNumberHomeFax : CNLabelPhoneNumberWorkFax
        }
        if kinds.contains("pager") { return CNLabelPhoneNumberPager }
        if kinds.contains("iphone") { return CNLabelPhoneNumberiPhone }
        if kinds.contains("cell") || kinds.contains("mobile") { return CNLabelPhoneNumberMobile }
        if kinds.contains("main") { return CNLabelPhoneNumberMain }
        return label(kinds)
    }
}

extension PhoneContact.Address {
    var systemAddress: CNPostalAddress {
        let address = CNMutablePostalAddress()
        address.street = street
        address.city = city
        address.state = region
        address.postalCode = postalCode
        address.country = country
        return address
    }
}

extension PhoneContactDetails {
    /// The addresses and the birthday of a vCard, for the contacts whose server gives no other form of them.
    public init(vCard: String) {
        self.init()
        guard let card = try? CNContactVCardSerialization.contacts(with: Data(vCard.utf8)).first else { return }
        addresses = card.postalAddresses.map { labeled in
            let address = labeled.value
            let kinds: [String] =
                switch labeled.label {
                case CNLabelHome: ["home"]
                case CNLabelWork: ["work"]
                default: []
                }
            return PhoneContact.Address(
                street: address.street, city: address.city, region: address.state, postalCode: address.postalCode,
                country: address.country, kinds: kinds)
        }
        guard let date = card.birthday, let month = date.month, let day = date.day else { return }
        // 1604: how Apple's own cards say « no year ».
        if let year = date.year, year != 1604, year != NSDateComponentUndefined {
            birthday = String(format: "%04d-%02d-%02d", year, month, day)
        } else {
            birthday = String(format: "--%02d-%02d", month, day)
        }
    }
}
#endif
