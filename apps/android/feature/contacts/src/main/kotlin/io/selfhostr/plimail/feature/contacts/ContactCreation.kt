package io.selfhostr.plimail.feature.contacts

import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.LookFailedException
import io.selfhostr.plimail.core.network.SentWithoutAnswer
import io.selfhostr.plimail.core.network.meansNoServer
import kotlinx.coroutines.CancellationException

/** A new contact as the form says it, and where it goes. */
internal data class WantedContact(val target: ContactSource, val draft: ContactDraft)

/**
 * The creation of one contact, from the first "save" of its form until the server has it as the form says. A creation
 * whose answer was lost is looked for before another one goes; one that arrived with what the form said then is brought
 * to what it says now.
 */
internal class ContactCreation(private val repository: ContactsRepository, settleMs: Long) {
    /** On the server. [has]: what it is there, null when a change of it had no answer. */
    private class Made(val id: String, val source: ContactSource, var has: ContactDraft?)

    private var made: Made? = null
    private val tries = SentWithoutAnswer<WantedContact>(settleMs) { repository.idsOf(it.target, it.draft) }

    /** The server has the contact, or may have it. */
    val mayBeThere: Boolean get() = made != null || tries.inDoubt

    suspend fun save(target: ContactSource, draft: ContactDraft): ContactCard {
        if (made == null) {
            made = tries.arrived()?.let { Made(it.id, it.content.target, it.content.draft) }?.also { tries.forget() }
        }
        made?.let { there -> finish(there, target, draft)?.let { return it } }
        made = null
        return tries.send(WantedContact(target, draft)) { repository.create(target, draft) }
    }

    /** The contact as the form says; null when it is not there any more and is to be created. */
    private suspend fun finish(there: Made, target: ContactSource, draft: ContactDraft): ContactCard? {
        // Read again each time: an address book only takes a change of the version it has.
        val card = try {
            repository.get(there.source, there.id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is ApiException && e.status == 404) return null
            throw if (e.meansNoServer()) LookFailedException(e) else e
        }
        if (there.source != target) {
            // No route moves a contact.
            repository.delete(card)
            return null
        }
        if (there.has == draft || ContactDraft.from(card).trimmed() == draft.trimmed()) {
            repository.changed()
            return card
        }
        there.has = null
        return repository.update(card, draft)
    }
}

/** The same contact, whatever the spaces, the case of the addresses and the way the numbers are written. */
internal fun ContactDraft.says(other: ContactDraft): Boolean = saysBesidesNote(other) && note.evenSpaces() == other.note.evenSpaces()

internal fun ContactDraft.saysBesidesNote(other: ContactDraft): Boolean =
    fullName.evenSpaces() == other.fullName.evenSpaces() &&
        organization.evenSpaces() == other.organization.evenSpaces() &&
        cleanEmails.map { it.lowercase() }.toSet() == other.cleanEmails.map { it.lowercase() }.toSet() &&
        cleanPhones.map(::digits).toSet() == other.cleanPhones.map(::digits).toSet()

private fun ContactDraft.trimmed() =
    ContactDraft(firstName.trim(), lastName.trim(), organization.trim(), cleanEmails, cleanPhones, note.trim())

/** What to search the server for: one word without spaces, which it keeps as it was sent. */
internal fun ContactDraft.searchWord(): String =
    listOf(cleanEmails.firstOrNull().orEmpty(), fullName, organization, cleanPhones.firstOrNull().orEmpty())
        .first { it.isNotBlank() }.trim().split(Regex("\\s+")).maxBy { it.length }

private fun digits(number: String): String = number.filter { it.isDigit() || it == '+' }.ifEmpty { number.trim() }

private fun String.evenSpaces(): String = trim().replace(Regex("\\s+"), " ")
