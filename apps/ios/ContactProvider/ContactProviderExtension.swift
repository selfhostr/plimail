import ContactProvider
import ExtensionFoundation
import Foundation
import PlimailPhoneContacts
import os

/// Gives iOS the contacts the app copied (PhoneContactsStore), read only. iOS starts it when the app says something changed, and by
/// itself from time to time. It never reaches the server, and never sees the phone's own contacts.
@main
final class PlimailContactProvider: ContactProviderExtension {
    init() {}

    func configure(for domain: any ContactProviderDomain) {}

    func enumerator(for collection: ContactItem.Identifier) -> any ContactItemEnumerator {
        CopyEnumerator(store: PhoneContactsStore.shared())
    }

    func invalidate() async throws {}
}

private struct CopyEnumerator: ContactItemEnumerator {
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "plimail", category: "contacts")

    let store: PhoneContactsStore

    /// Without a copy (turned off, signed out) there is nobody to show: an empty one, not an error, so that iOS removes the rest.
    private func copy() throws -> PhoneContactsCopy {
        try store.load() ?? PhoneContactsCopy(owner: "", epoch: "none")
    }

    func enumerateContent(in page: ContactItemPage, for observer: any ContactItemContentObserver) async {
        do {
            let marker = page == .initialPage ? nil : page.generationMarker
            let found = try copy().page(marker: marker, offset: page.offset, count: observer.suggestedPageSize)
            observer.didEnumerate(items(found.contacts))
            if found.more {
                let next = ContactItemPage(generationMarker: found.marker, offset: page.offset + found.contacts.count)
                observer.didFinishEnumeratingPage(upTo: next)
            } else {
                observer.didFinishEnumeratingContent(upTo: found.marker)
            }
        } catch is PhoneContactsCopy.Expired {
            observer.didFinishEnumeratingContentWithError(ContactProviderError.pageExpired)
        } catch {
            Self.log.error("copy unreadable: \(String(describing: error), privacy: .public)")
            observer.didFinishEnumeratingContentWithError(ContactProviderError.cannotEnumerate)
        }
    }

    func enumerateChanges(startingAt anchor: ContactItemSyncAnchor, for observer: any ContactItemChangeObserver) async {
        do {
            let found = try copy().changes(since: anchor.generationMarker, count: observer.suggestedBatchSize)
            if !found.updated.isEmpty { observer.didUpdate(items(found.updated)) }
            if !found.deleted.isEmpty { observer.didDelete(found.deleted.map { ContactItem.Identifier($0) }) }
            let next = ContactItemSyncAnchor(generationMarker: found.marker, offset: 0)
            observer.didFinishEnumeratingChanges(upTo: next, moreComing: found.more)
        } catch is PhoneContactsCopy.Expired {
            observer.didFinishEnumeratingChangesWithError(ContactProviderError.changeAnchorExpired)
        } catch {
            Self.log.error("copy unreadable: \(String(describing: error), privacy: .public)")
            observer.didFinishEnumeratingChangesWithError(ContactProviderError.cannotEnumerate)
        }
    }

    func invalidate() async {}

    private func items(_ contacts: [(id: String, contact: PhoneContact)]) -> [ContactItem] {
        contacts.map { id, contact in
            let photo = contact.photo.flatMap { store.photo($0) }
            return ContactItem.contact(contact.systemContact(photo: photo), ContactItem.Identifier(id))
        }
    }
}
