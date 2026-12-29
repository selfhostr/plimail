package io.selfhostr.plimail.feature.contacts

import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.ContactsApi
import io.selfhostr.plimail.api.models.AddressBooksUpdateContactRequest
import io.selfhostr.plimail.api.models.AddressBooksUpdateContactRequestEmailsInner
import io.selfhostr.plimail.api.models.AddressBooksUpdateContactRequestName
import io.selfhostr.plimail.api.models.AddressBooksUpdateContactRequestPhonesInner
import io.selfhostr.plimail.api.models.ContactEmail
import io.selfhostr.plimail.api.models.ContactInput
import io.selfhostr.plimail.api.models.ContactPhone
import io.selfhostr.plimail.api.models.RemoteContactInput
import io.selfhostr.plimail.core.network.Patch
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import javax.inject.Inject
import javax.inject.Singleton

/** A page of the list and how many contacts match in all (the search field says "Rechercher 236 contacts"). */
data class ContactPage(val contacts: List<ContactSummary>, val total: Int, val truncated: Boolean = false)

/**
 * The contacts of both sources behind one interface. Every write bumps [changes], which the list and the
 * detail follow to reload after an edit made on another screen.
 */
@Singleton
class ContactsRepository @Inject constructor(
    private val contacts: ContactsApi,
    private val books: AddressBooksApi,
) {
    private val _changes = MutableStateFlow(0)
    val changes: StateFlow<Int> = _changes.asStateFlow()
    private val _pulls = MutableStateFlow(0)

    /** Each [changes], and each pull on the list: the contacts shown in the phone follow (PhoneContactsWork). */
    val refreshes: Flow<Int> = combine(_changes, _pulls) { changes, pulls -> changes + pulls }

    fun pulled() = _pulls.update { it + 1 }

    suspend fun addressBooks(): List<AddressBookInfo> = books.addressBooksList().bodyOrThrow().map { it.toInfo() }

    suspend fun list(filter: ContactFilter, query: String): ContactPage {
        val q = query.trim().ifEmpty { null }
        return when (filter) {
            is ContactFilter.InBook -> {
                val page = books.addressBooksListContacts(filter.book.id, q).bodyOrThrow()
                ContactPage(page.contacts.map { it.toSummary() }, page.contacts.size, page.truncated)
            }
            else -> {
                val isAuto = when (filter) {
                    ContactFilter.Saved -> "false"
                    ContactFilter.Collected -> "true"
                    else -> null
                }
                // 500 is the route's maximum; past it the list says how many more there are (`total`).
                val page = contacts.contactsList(q = q, limit = PAGE, isAuto = isAuto).bodyOrThrow()
                ContactPage(page.contacts.map { it.toSummary() }, page.total, page.total > page.contacts.size)
            }
        }
    }

    suspend fun get(source: ContactSource, id: String, book: AddressBookInfo? = null): ContactCard = when (source) {
        ContactSource.Local -> contacts.contactsGet(id).bodyOrThrow().toCard()
        is ContactSource.Book -> books.addressBooksGetContact(id).bodyOrThrow().toCard(book)
    }

    /** [key]: that of this creation, the same for each of its tries, on a server that takes one ([ContactCreation]). */
    suspend fun create(source: ContactSource, draft: ContactDraft, key: String? = null): ContactCard {
        val card = when (source) {
            ContactSource.Local -> contacts.contactsCreate(draft.toLocalInput(), key).bodyOrThrow().toCard()
            is ContactSource.Book -> books.addressBooksCreateContact(source.bookId, draft.toRemoteInput(null), key).bodyOrThrow().toCard(null)
        }
        _changes.update { it + 1 }
        return card
    }

    /**
     * The ids of the contacts of [source] that say what [draft] does, null when there are too many to read them all. The
     * list of an address book has no notes: they are not compared there.
     */
    internal suspend fun idsOf(source: ContactSource, draft: ContactDraft): Set<String>? {
        val q = draft.searchWord()
        return when (source) {
            ContactSource.Local -> {
                val page = contacts.contactsList(q = q, limit = PAGE).bodyOrThrow()
                page.contacts.filter { it.toDraft().says(draft) }.map { it.id }.toSet().takeIf { page.total <= page.contacts.size }
            }
            is ContactSource.Book -> {
                val page = books.addressBooksListContacts(source.bookId, q).bodyOrThrow()
                page.contacts.filter { it.toDraft().saysBesidesNote(draft) }.map { it.id }.toSet().takeIf { !page.truncated }
            }
        }
    }

    /** A contact is there, or may be, without a write of this phone that says so: the list reads again. */
    fun changed() = _changes.update { it + 1 }

    suspend fun update(original: ContactCard, draft: ContactDraft): ContactCard {
        val card = when (original.source) {
            ContactSource.Local -> contacts.contactsUpdate(original.id, draft.toLocalInput()).bodyOrThrow().toCard()
            is ContactSource.Book -> {
                val input = draft.toRemoteInput(original)
                val body = AddressBooksUpdateContactRequest(
                    formattedName = input.formattedName,
                    name = input.name,
                    emails = input.emails,
                    phones = input.phones,
                    organization = input.organization,
                    note = input.note,
                    etag = original.etag,
                )
                books.addressBooksUpdateContact(original.id, body).bodyOrThrow().toCard(null)
            }
        }
        _changes.update { it + 1 }
        return card
    }

    suspend fun delete(card: ContactCard) {
        when (card.source) {
            ContactSource.Local -> contacts.contactsDelete(card.id).bodyOrThrow()
            // The route needs the etag the client read (409 when the card changed since); a card the server
            // rewrote has none until the next sync, which the 409 then asks for.
            is ContactSource.Book -> books.addressBooksDeleteContact(card.id, card.etag.orEmpty()).bodyOrThrow()
        }
        _changes.update { it + 1 }
    }

    private companion object {
        const val PAGE = 500
    }
}

/** `contacts.create` / `contacts.update`: empty strings clear a field, the first address is the primary one. */
internal fun ContactDraft.toLocalInput() = ContactInput(
    displayName = Patch.Value(fullName),
    firstName = Patch.Value(firstName.trim()),
    lastName = Patch.Value(lastName.trim()),
    organization = Patch.Value(organization.trim()),
    notes = Patch.Value(note.trim()),
    emails = cleanEmails.mapIndexed { i, v -> ContactEmail(v, type = "other", primary = i == 0) },
    phones = cleanPhones.map { ContactPhone(it, type = "mobile") },
)

/**
 * `RemoteContactInput`: each value keeps the CardDAV types of the one it replaces at the same position, so an
 * edited number stays `work`; the server writes back everything else on the card unchanged.
 */
internal fun ContactDraft.toRemoteInput(original: ContactCard?): RemoteContactInput {
    val name = fullName
    return RemoteContactInput(
        formattedName = name.ifEmpty { null },
        name = AddressBooksUpdateContactRequestName(given = firstName.trim(), family = lastName.trim()),
        emails = cleanEmails.mapIndexed { i, v ->
            AddressBooksUpdateContactRequestEmailsInner(v, types = original?.emailTypes?.getOrNull(i)?.ifEmpty { null }, pref = if (i == 0) true else null)
        },
        phones = cleanPhones.mapIndexed { i, v ->
            AddressBooksUpdateContactRequestPhonesInner(v, types = original?.phoneTypes?.getOrNull(i)?.ifEmpty { null })
        },
        organization = organization.trim(),
        note = note.trim(),
    )
}
