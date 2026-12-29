package io.selfhostr.plimail.feature.contacts

import io.selfhostr.plimail.core.ui.appLocale
import io.selfhostr.plimail.api.models.AddressBook
import io.selfhostr.plimail.api.models.Contact
import io.selfhostr.plimail.api.models.ContactDetail
import io.selfhostr.plimail.api.models.ContactListItem
import io.selfhostr.plimail.api.models.RemoteContact
import io.selfhostr.plimail.api.models.RemoteContactDetail
import io.selfhostr.plimail.api.models.RemoteContactName
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import java.text.Normalizer

/**
 * Where a contact lives: the server's own contacts (`/api/contacts`, with those collected from sent mail) or an
 * address book of a CardDAV account (`/api/address-books`). Both show in one list; the source picks the calls.
 */
sealed interface ContactSource {
    data object Local : ContactSource

    data class Book(val bookId: String) : ContactSource

    /** The navigation argument: `local`, or the address book id. */
    val key: String get() = when (this) {
        Local -> LOCAL_KEY
        is Book -> bookId
    }

    companion object {
        const val LOCAL_KEY = "local"

        fun of(key: String): ContactSource = if (key == LOCAL_KEY) Local else Book(key)
    }
}

/** By its [ContactSource.key]. */
internal object ContactSourceSerializer : KSerializer<ContactSource> {
    override val descriptor = PrimitiveSerialDescriptor("ContactSource", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: ContactSource) = encoder.encodeString(value.key)
    override fun deserialize(decoder: Decoder): ContactSource = ContactSource.of(decoder.decodeString())
}

/** The chips under the search field: the server's contacts (all, kept by hand, collected) or one address book. */
sealed interface ContactFilter {
    data object All : ContactFilter
    data object Saved : ContactFilter
    data object Collected : ContactFilter
    data class InBook(val book: AddressBookInfo) : ContactFilter

    val source: ContactSource get() = if (this is InBook) ContactSource.Book(book.id) else ContactSource.Local
}

data class AddressBookInfo(val id: String, val name: String, val accountName: String, val readOnly: Boolean, val count: Int)

/** One row of the list. */
data class ContactSummary(
    val id: String,
    val source: ContactSource,
    val name: String,
    val email: String?,
    val organization: String? = null,
    val collected: Boolean = false,
) {
    val initial: String get() = initialOf(name)
}

/** An email address or a phone number, with the label the server gave it (`work`, `home`, `cell`...). */
data class LabeledValue(val value: String, val type: String? = null)

/** What the detail screen shows and the edit form starts from. */
data class ContactCard(
    val id: String,
    val source: ContactSource,
    val name: String,
    val firstName: String = "",
    val lastName: String = "",
    val organization: String = "",
    val emails: List<LabeledValue> = emptyList(),
    val phones: List<LabeledValue> = emptyList(),
    val note: String = "",
    val collected: Boolean = false,
    /** CardDAV version read, sent back on a change so the server refuses to overwrite a newer card. */
    val etag: String? = null,
    val readOnly: Boolean = false,
    val bookName: String? = null,
    val birthday: String? = null,
    val addresses: List<String> = emptyList(),
    /** The CardDAV types of each address and number, kept on a save (the form only edits the values). */
    val emailTypes: List<List<String>> = emptyList(),
    val phoneTypes: List<List<String>> = emptyList(),
) {
    val initial: String get() = initialOf(name)
}

/** The edit form, the same for both sources. */
@Serializable
data class ContactDraft(
    val firstName: String = "",
    val lastName: String = "",
    val organization: String = "",
    val emails: List<String> = listOf(""),
    val phones: List<String> = listOf(""),
    val note: String = "",
) {
    val cleanEmails: List<String> get() = emails.map { it.trim() }.filter { it.isNotEmpty() }
    val cleanPhones: List<String> get() = phones.map { it.trim() }.filter { it.isNotEmpty() }
    val fullName: String get() = listOf(firstName.trim(), lastName.trim()).filter { it.isNotEmpty() }.joinToString(" ")

    /** What the contact is known by, when it says anything. */
    internal val label: String get() = (listOf(fullName, organization) + cleanEmails + cleanPhones).firstOrNull { it.isNotBlank() }.orEmpty().trim()

    companion object {
        /** A card with a display name only (no first or last name) puts that name in the first name field. */
        fun from(card: ContactCard) = ContactDraft(
            firstName = card.firstName.ifEmpty {
                val nameOnly = card.lastName.isEmpty() && card.name != card.emails.firstOrNull()?.value && card.name != card.organization
                if (nameOnly) card.name else ""
            },
            lastName = card.lastName,
            organization = card.organization,
            emails = card.emails.map { it.value }.ifEmpty { listOf("") },
            phones = card.phones.map { it.value }.ifEmpty { listOf("") },
            note = card.note,
        )
    }
}

/** The first letter for the avatar and the section header, without its accent; `#` for anything else. */
internal fun initialOf(name: String): String {
    val first = name.trim().firstOrNull() ?: return "#"
    val folded = Normalizer.normalize(first.toString(), Normalizer.Form.NFD).firstOrNull() ?: return "#"
    return if (folded.isLetter()) folded.uppercase(appLocale()) else "#"
}

/** Groups by initial, letters first then `#`, names sorted the French way. */
internal fun groupByLetter(contacts: List<ContactSummary>): List<Pair<String, List<ContactSummary>>> {
    val collator = java.text.Collator.getInstance(appLocale()).apply { strength = java.text.Collator.PRIMARY }
    return contacts
        .sortedWith { a, b -> collator.compare(a.name, b.name) }
        .groupBy { it.initial }
        .toList()
        .sortedWith { a, b ->
            when {
                a.first == "#" -> 1
                b.first == "#" -> -1
                else -> collator.compare(a.first, b.first)
            }
        }
}

// ---- From the API models. -------------------------------------------------------------------------------------

private fun localName(displayName: String?, first: String?, last: String?, email: String?): String =
    displayName?.takeIf { it.isNotBlank() }
        ?: listOfNotNull(first, last).filter { it.isNotBlank() }.joinToString(" ").takeIf { it.isNotBlank() }
        ?: email.orEmpty()

internal fun ContactListItem.toSummary() = ContactSummary(
    id = id,
    source = ContactSource.Local,
    name = localName(displayName, firstName, lastName, primaryEmail ?: emails.firstOrNull()?.value),
    email = primaryEmail ?: emails.firstOrNull()?.value,
    organization = organization,
    collected = isAuto,
)

internal fun ContactListItem.toDraft() = ContactDraft(
    firstName = firstName.orEmpty(),
    lastName = lastName.orEmpty(),
    organization = organization.orEmpty(),
    emails = emails.map { it.value },
    phones = phones.map { it.value },
    note = notes.orEmpty(),
)

internal fun RemoteContact.toDraft() = ContactDraft(
    firstName = name?.given.orEmpty(),
    lastName = name?.family.orEmpty(),
    organization = organization.orEmpty(),
    emails = emails.map { it.value },
    phones = phones.map { it.value },
)

internal fun ContactDetail.toCard() = ContactCard(
    id = id,
    source = ContactSource.Local,
    name = localName(displayName, firstName, lastName, primaryEmail ?: emails.firstOrNull()?.value),
    firstName = firstName.orEmpty(),
    lastName = lastName.orEmpty(),
    organization = organization.orEmpty(),
    emails = emails.map { LabeledValue(it.value, it.type) },
    phones = phones.map { LabeledValue(it.value, it.type) },
    note = notes.orEmpty(),
    collected = isAuto,
)

/** `contacts.create` and `contacts.update` answer the row without photo nor vCard: same fields as the detail. */
internal fun Contact.toCard() = ContactCard(
    id = id,
    source = ContactSource.Local,
    name = localName(displayName, firstName, lastName, primaryEmail ?: emails.firstOrNull()?.value),
    firstName = firstName.orEmpty(),
    lastName = lastName.orEmpty(),
    organization = organization.orEmpty(),
    emails = emails.map { LabeledValue(it.value, it.type) },
    phones = phones.map { LabeledValue(it.value, it.type) },
    note = notes.orEmpty(),
    collected = isAuto,
)

private fun remoteName(formatted: String, name: RemoteContactName?, org: String?, email: String?): String =
    formatted.takeIf { it.isNotBlank() }
        ?: name?.let { listOf(it.given, it.family).filter { p -> p.isNotBlank() }.joinToString(" ") }?.takeIf { it.isNotBlank() }
        ?: org?.takeIf { it.isNotBlank() }
        ?: email.orEmpty()

internal fun RemoteContact.toSummary() = ContactSummary(
    id = id,
    source = ContactSource.Book(bookId),
    name = remoteName(formattedName, name, organization, emails.firstOrNull()?.value),
    email = (emails.firstOrNull { it.pref } ?: emails.firstOrNull())?.value,
    organization = organization,
)

internal fun RemoteContactDetail.toCard(book: AddressBookInfo?) = ContactCard(
    id = id,
    source = ContactSource.Book(bookId),
    name = remoteName(formattedName, name, organization, emails.firstOrNull()?.value),
    firstName = name?.given.orEmpty(),
    lastName = name?.family.orEmpty(),
    organization = organization.orEmpty(),
    emails = emails.map { LabeledValue(it.value, it.types.firstOrNull()) },
    phones = phones.map { LabeledValue(it.value, it.types.firstOrNull()) },
    note = note.orEmpty(),
    etag = etag,
    readOnly = book?.readOnly ?: false,
    bookName = book?.name,
    birthday = birthday,
    addresses = addresses.map { a ->
        listOf(a.street, listOf(a.postalCode, a.city).filter { it.isNotBlank() }.joinToString(" "), a.region, a.country)
            .filter { it.isNotBlank() }.joinToString("\n")
    }.filter { it.isNotBlank() },
    emailTypes = emails.map { it.types },
    phoneTypes = phones.map { it.types },
)

internal fun AddressBook.toInfo() = AddressBookInfo(id = id, name = name, accountName = accountName, readOnly = readOnly, count = contactCount)
