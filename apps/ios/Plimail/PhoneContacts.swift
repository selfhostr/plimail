import ContactProvider
import Foundation
import PlimailKit
import PlimailPhoneContacts
import SwiftUI

/// The contacts in the phone's Contacts: when the app reads them again, and iOS's side of it. The work is PhoneContactsKeeper's.
@MainActor
enum PhoneContacts {
    static let keeper = PhoneContactsKeeper(system: system(), store: store(), defaults: .standard)

    static func owner(server: URL, userId: String) -> String { "\(server.absoluteString) \(userId)" }

    /// After a sign-out: what is left on the phone goes, and iOS is given the time to take the contacts away.
    static func forget() {
        let time = BackgroundTime("Plimail contacts")
        let task = keeper.forget()
        Task {
            await task.value
            time.end()
        }
    }

    /// Reads the server when the last reading is old enough (`force`: a contact, an account or a book was just changed).
    static func refresh(client: PlimailClient, user: User, force: Bool = false) {
        guard keeper.isOffered else { return }
        let owner = owner(server: client.serverURL, userId: user.id)
        Task { await keeper.refresh(owner: owner, from: client, force: force) }
    }

    static func refreshInBackground(client: PlimailClient, user: User) async {
        guard keeper.isOffered else { return }
        let owner = owner(server: client.serverURL, userId: user.id)
        await keeper.refresh(owner: owner, from: client, background: true)
    }

    private static func system() -> (any PhoneContactsSystem)? {
        #if DEBUG
        if FakePhoneContactsSystem.isUsed { return FakePhoneContactsSystem() }
        #endif
        if #available(iOS 18.0, *) { return ContactProviderSystem() }
        return nil
    }

    private static func store() -> PhoneContactsStore {
        #if DEBUG
        if FakePhoneContactsSystem.isUsed {
            return PhoneContactsStore(folder: URL.temporaryDirectory.appendingPathComponent("PhoneContacts", isDirectory: true))
        }
        #endif
        return .shared()
    }
}

@available(iOS 18.0, *)
private struct ContactProviderSystem: PhoneContactsSystem {
    func isEnabled() -> Bool { (try? ContactProviderManager())?.isEnabled ?? false }

    func enable() async throws { try await ContactProviderManager().enable() }

    func disable() async throws { try await ContactProviderManager().disable() }

    func signal() async throws { try await ContactProviderManager().signalEnumerator() }
}

#if DEBUG
/// `-fakePhoneContacts`: the setting without iOS's own question, for the UI tests of an unsigned build.
private struct FakePhoneContactsSystem: PhoneContactsSystem {
    static let isUsed = ProcessInfo.processInfo.arguments.contains("-fakePhoneContacts")
    private static let key = "fakePhoneContactsEnabled"

    func isEnabled() -> Bool { UserDefaults.standard.bool(forKey: Self.key) }

    func enable() async throws { UserDefaults.standard.set(true, forKey: Self.key) }

    func disable() async throws { UserDefaults.standard.set(false, forKey: Self.key) }

    func signal() async throws {}
}
#endif

/// Réglages › Contacts: « Afficher mes contacts dans le téléphone », then the address books when there are several.
struct PhoneContactsRows: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var busy = false
    @State private var failure: String?

    private var keeper: PhoneContactsKeeper { PhoneContacts.keeper }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            row
            if let failure { ErrorText(message: failure).padding(.horizontal, 14).padding(.vertical, 6) }
            if keeper.isOn, keeper.books.count > 1 {
                ForEach(keeper.books) { book in bookRow(book) }
            }
        }
    }

    private var row: some View {
        HStack(spacing: 12) {
            Image(systemName: "person.crop.circle")
                .plimailFont(17)
                .symbolRenderingMode(.monochrome)
                .foregroundStyle(Color.ink2)
                .frame(width: 20)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("Afficher mes contacts dans le téléphone").plimailFont(15).foregroundStyle(Color.ink)
                Text("Visibles aussi quand Plimail est verrouillé.").plimailFont(13).foregroundStyle(Color.ink2)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            Toggle("Afficher mes contacts dans le téléphone", isOn: isOn)
                .labelsHidden()
                .tint(Color.info)
                .disabled(busy || store.sample != nil)
                .accessibilityIdentifier("phoneContactsToggle")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(minHeight: 48)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private func bookRow(_ book: PhoneBook) -> some View {
        let name = title(book)
        return HStack(spacing: 12) {
            Text(name).plimailFont(15).foregroundStyle(Color.ink).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 8)
            Toggle(name, isOn: shown(book))
                .labelsHidden()
                .tint(Color.info)
                .accessibilityIdentifier("phoneBook-\(book.id)")
        }
        .padding(.leading, 46)
        .padding(.trailing, 14)
        .padding(.vertical, 6)
        .frame(minHeight: 48)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    /// "Personnel · Bureau"; the account's name only when it says something more.
    private func title(_ book: PhoneBook) -> String {
        if book.id == PhoneBook.ownId { return String(localized: "Ajoutés dans Plimail") }
        if book.account.isEmpty || book.account == book.name { return book.name }
        return "\(book.name) · \(book.account)"
    }

    private var isOn: Binding<Bool> {
        Binding(get: { keeper.isOn }, set: { on in if on { turnOn() } else { turnOff() } })
    }

    private func shown(_ book: PhoneBook) -> Binding<Bool> {
        Binding(
            get: { !keeper.hiddenBooks.contains(book.id) },
            set: { shown in
                keeper.setBook(book.id, shown: shown)
                model.refreshPhoneContacts(force: true)
            })
    }

    private func turnOn() {
        guard let owner = model.phoneContactsOwner else { return }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                try await keeper.turnOn(owner: owner)
                model.refreshPhoneContacts(force: true)
            } catch {
                Log.contacts.error("refusé par iOS: \(String(describing: error), privacy: .public)")
                failure = String(localized: "L'iPhone ne l'a pas permis. Activez Plimail dans Réglages › Apps › Contacts.")
            }
        }
    }

    private func turnOff() {
        failure = nil
        PhoneContacts.forget()
    }
}
