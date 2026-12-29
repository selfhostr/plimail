package io.selfhostr.plimail.feature.contacts.phone

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.ContactsContract.CommonDataKinds.Email
import android.provider.ContactsContract.CommonDataKinds.Event
import android.provider.ContactsContract.CommonDataKinds.Organization
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.ContactsContract.CommonDataKinds.Photo
import android.provider.ContactsContract.CommonDataKinds.StructuredName
import android.provider.ContactsContract.CommonDataKinds.StructuredPostal
import android.provider.ContactsContract.Data
import io.selfhostr.plimail.api.models.ContactListItem
import io.selfhostr.plimail.api.models.RemoteContact
import io.selfhostr.plimail.api.models.RemoteContactDetail
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Base64

/** A contact as it is written in the phone. */
@Serializable
internal data class PhoneContact(
    /** Empty when the contact has none: Android then shows the organisation or the address by itself. */
    val name: String = "",
    val given: String = "",
    val family: String = "",
    val middle: String = "",
    val prefix: String = "",
    val suffix: String = "",
    val organization: String = "",
    val phones: List<Labeled> = emptyList(),
    val emails: List<Labeled> = emptyList(),
    val addresses: List<Address> = emptyList(),
    /** `1980-05-12`, or `--05-12` without a year. */
    val birthday: String? = null,
    /** A small JPEG, in base64. */
    val photo: String? = null,
) {
    @Serializable
    data class Labeled(val value: String, val types: List<String> = emptyList())

    @Serializable
    data class Address(val street: String, val city: String, val region: String, val postalCode: String, val country: String, val types: List<String> = emptyList())

    val isEmpty: Boolean get() = name.isEmpty() && organization.isEmpty() && phones.isEmpty() && emails.isEmpty()

    /** The same for the same content, whatever wrote it: a contact is written again only when this changes. */
    fun hash(): String = sha256(Json.encodeToString(serializer(), this))

    /** One row of the phone's `Data` table per value; the raw contact they belong to is the writer's. */
    fun rows(): List<ContentValues> = buildList {
        if (name.isNotEmpty()) {
            add(
                row(StructuredName.CONTENT_ITEM_TYPE) {
                    put(StructuredName.DISPLAY_NAME, name)
                    putText(StructuredName.GIVEN_NAME, given)
                    putText(StructuredName.FAMILY_NAME, family)
                    putText(StructuredName.MIDDLE_NAME, middle)
                    putText(StructuredName.PREFIX, prefix)
                    putText(StructuredName.SUFFIX, suffix)
                },
            )
        }
        if (organization.isNotEmpty()) {
            add(
                row(Organization.CONTENT_ITEM_TYPE) {
                    put(Organization.COMPANY, organization)
                    put(Organization.TYPE, Organization.TYPE_WORK)
                },
            )
        }
        phones.forEach { add(row(Phone.CONTENT_ITEM_TYPE) { put(Phone.NUMBER, it.value); put(Phone.TYPE, phoneType(it.types)) }) }
        emails.forEach { add(row(Email.CONTENT_ITEM_TYPE) { put(Email.ADDRESS, it.value); put(Email.TYPE, emailType(it.types)) }) }
        addresses.forEach {
            add(
                row(StructuredPostal.CONTENT_ITEM_TYPE) {
                    putText(StructuredPostal.STREET, it.street)
                    putText(StructuredPostal.CITY, it.city)
                    putText(StructuredPostal.REGION, it.region)
                    putText(StructuredPostal.POSTCODE, it.postalCode)
                    putText(StructuredPostal.COUNTRY, it.country)
                    put(StructuredPostal.TYPE, addressType(it.types))
                },
            )
        }
        birthday?.let { add(row(Event.CONTENT_ITEM_TYPE) { put(Event.START_DATE, it); put(Event.TYPE, Event.TYPE_BIRTHDAY) }) }
        photo?.let { add(row(Photo.CONTENT_ITEM_TYPE) { put(Photo.PHOTO, Base64.getDecoder().decode(it)) }) }
    }

    private fun row(type: String, fill: ContentValues.() -> Unit) = ContentValues().apply {
        put(Data.MIMETYPE, type)
        // The Contacts app and the others may read it, not change it: it comes from Plimail and goes back nowhere.
        put(Data.IS_READ_ONLY, 1)
        fill()
    }

    private fun ContentValues.putText(key: String, value: String) {
        if (value.isNotEmpty()) put(key, value)
    }
}

/**
 * The contacts (key, book, content) that another book says too: the same name, no address, number or organisation the other does
 * not have. The fuller one stays, else the first. Android joins what several accounts say of someone, not what one account does.
 */
internal fun repeated(contacts: List<Triple<String, String, PhoneContact>>): Set<String> = buildSet {
    contacts.filter { it.third.name.isNotEmpty() }.groupBy { it.third.name.folded() }.values.filter { it.size > 1 }.forEach { same ->
        val kept = mutableListOf<Triple<String, String, PhoneContact>>()
        same.sortedByDescending { it.third.values().size }.forEach { one ->
            val (key, book, contact) = one
            val said = kept.any { (_, other, fuller) ->
                other != book && fuller.values().containsAll(contact.values()) &&
                    (contact.organization.isEmpty() || contact.organization.folded() == fuller.organization.folded())
            }
            if (said) add(key) else kept += one
        }
    }
}

private fun String.folded() = Normalizer.normalize(this, Normalizer.Form.NFD).filter { it.isLetterOrDigit() }.lowercase()

private fun PhoneContact.values(): Set<String> = emails.map { it.value.lowercase() }.toSet() + phones.map { p -> p.value.filter { it.isDigit() || it == '+' } }

internal fun sha256(text: String): String =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

// ---- From the API models. -------------------------------------------------------------------------------------

/** Far more than anyone has: what is written of one contact fits in one batch, whatever the card holds. */
private const val MAX_VALUES = 40
private const val MAX_LENGTH = 500

private fun String?.clean(): String = orEmpty().trim().take(MAX_LENGTH)

private fun List<PhoneContact.Labeled>.clean() = map { it.copy(value = it.value.clean()) }.filter { it.value.isNotEmpty() }.distinctBy { it.value.lowercase() }.take(MAX_VALUES)

internal fun ContactListItem.toPhoneContact(photo: String? = null) = PhoneContact(
    name = displayName.clean().ifEmpty { listOf(firstName.clean(), lastName.clean()).filter { it.isNotEmpty() }.joinToString(" ") },
    given = firstName.clean(),
    family = lastName.clean(),
    organization = organization.clean(),
    phones = phones.map { PhoneContact.Labeled(it.value, listOfNotNull(it.type)) }.clean(),
    emails = emails.sortedByDescending { it.primary == true }.map { PhoneContact.Labeled(it.value, listOfNotNull(it.type)) }.clean(),
    photo = photo,
)

internal fun RemoteContact.toPhoneContact() = PhoneContact(
    name = formattedName.clean().ifEmpty { listOf(name?.given.clean(), name?.family.clean()).filter { it.isNotEmpty() }.joinToString(" ") },
    given = name?.given.clean(),
    family = name?.family.clean(),
    middle = name?.additional.clean(),
    prefix = name?.prefixes.clean(),
    suffix = name?.suffixes.clean(),
    organization = organization.clean(),
    phones = phones.sortedByDescending { it.pref }.map { PhoneContact.Labeled(it.value, it.types) }.clean(),
    emails = emails.sortedByDescending { it.pref }.map { PhoneContact.Labeled(it.value, it.types) }.clean(),
)

/** What only the card itself says, added to what the list said. */
internal fun PhoneContact.with(detail: RemoteContactDetail) = copy(
    addresses = detail.addresses.map {
        PhoneContact.Address(it.street.clean(), it.city.clean(), it.region.clean(), it.postalCode.clean(), it.country.clean(), it.types)
    }.filter { it.street.isNotEmpty() || it.city.isNotEmpty() || it.region.isNotEmpty() || it.postalCode.isNotEmpty() || it.country.isNotEmpty() }
        .distinct().take(MAX_VALUES),
    birthday = birthdayOf(detail.birthday),
    photo = smallPhoto(detail.photo),
)

private val DATE = Regex("""^(\d{4})-?(\d{2})-?(\d{2})(?!\d)""")
private val DAY = Regex("""^--(\d{2})-?(\d{2})(?!\d)""")

/** The two forms Android reads; anything else is left out rather than shown wrong. */
internal fun birthdayOf(text: String?): String? {
    val value = text?.trim() ?: return null
    DATE.find(value)?.destructured?.let { (y, m, d) -> return "$y-$m-$d" }
    DAY.find(value)?.destructured?.let { (m, d) -> return "--$m-$d" }
    return null
}

private fun List<String>.has(vararg names: String) = any { type -> names.any { type.equals(it, ignoreCase = true) } }

internal fun phoneType(types: List<String>): Int = when {
    types.has("fax") -> if (types.has("home")) Phone.TYPE_FAX_HOME else Phone.TYPE_FAX_WORK
    types.has("pager") -> Phone.TYPE_PAGER
    types.has("cell", "mobile", "iphone") -> Phone.TYPE_MOBILE
    types.has("work") -> Phone.TYPE_WORK
    types.has("home") -> Phone.TYPE_HOME
    types.has("main") -> Phone.TYPE_MAIN
    else -> Phone.TYPE_OTHER
}

private fun emailType(types: List<String>): Int = when {
    types.has("work") -> Email.TYPE_WORK
    types.has("home") -> Email.TYPE_HOME
    else -> Email.TYPE_OTHER
}

private fun addressType(types: List<String>): Int = when {
    types.has("work") -> StructuredPostal.TYPE_WORK
    types.has("home") -> StructuredPostal.TYPE_HOME
    else -> StructuredPostal.TYPE_OTHER
}

private const val PHOTO_SIDE = 256
private const val PHOTO_QUALITY = 80

/** The photo of a card (`data:image/...;base64,...`) as a small JPEG in base64: many go in one write. Null when it cannot be read. */
internal fun smallPhoto(dataUri: String?): String? {
    val encoded = dataUri?.substringAfter(";base64,", "")?.takeIf { it.isNotEmpty() } ?: return null
    return try {
        val bytes = Base64.getDecoder().decode(encoded)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val side = maxOf(bounds.outWidth, bounds.outHeight)
        if (side <= 0) return null
        var sample = 1
        while (side / (sample * 2) >= PHOTO_SIDE) sample *= 2
        val read = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return null
        val largest = maxOf(read.width, read.height)
        val small = if (largest <= PHOTO_SIDE) {
            read
        } else {
            Bitmap.createScaledBitmap(read, (read.width * PHOTO_SIDE / largest).coerceAtLeast(1), (read.height * PHOTO_SIDE / largest).coerceAtLeast(1), true)
        }
        val out = ByteArrayOutputStream()
        small.compress(Bitmap.CompressFormat.JPEG, PHOTO_QUALITY, out)
        Base64.getEncoder().encodeToString(out.toByteArray())
    } catch (_: IllegalArgumentException) {
        null
    }
}
