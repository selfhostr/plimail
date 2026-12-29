package io.selfhostr.plimail.feature.contacts

import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CannotTellException
import io.selfhostr.plimail.core.network.CreateKeys
import io.selfhostr.plimail.core.network.CreateOnce
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.Created
import io.selfhostr.plimail.core.network.CreatedThenDeletedException
import io.selfhostr.plimail.core.network.LookFailedException
import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.core.network.SentWithoutAnswer
import io.selfhostr.plimail.core.network.leavesDoubt
import io.selfhostr.plimail.core.network.meansNoServer
import kotlinx.coroutines.CancellationException

/** A new contact as the form says it, and where it goes. */
internal data class WantedContact(val target: ContactSource, val draft: ContactDraft)

/**
 * The creation of one contact, from the first "save" of its form until the server has it as the form says. A creation
 * whose answer was lost never makes a second contact ([CreateOnce]); one that arrived with what the form said then is
 * brought to what it says now.
 */
internal class ContactCreation(
    private val repository: ContactsRepository,
    keys: CreateKeys,
    times: CreateTimes,
) {
    /**
     * On the server. [has]: what it is there, null when that is not known. [source]: where, or another address book.
     * [leaving]: its deletion was asked, to make it elsewhere, and had no answer.
     */
    private class Made(var id: String, val source: ContactSource, var has: ContactDraft?, var leaving: Boolean = false)

    private var made: Made? = null
    private val tries: CreateOnce<WantedContact, ContactCard> =
        CreateOnce(keys, times, SentWithoutAnswer(times.settleMs) { repository.idsOf(it.target, it.draft) }, idOf = { it.id }) { wanted, key ->
            repository.create(wanted.target, wanted.draft, key)
        }

    /** The server has the contact, or may have it. */
    val mayBeThere: Boolean get() = made != null || tries.mayBeThere

    private var takenAway = false

    /** The contact was deleted from where it was, and is not known to be where it is wanted yet. */
    val removed: Removed? get() = if (!takenAway) null else if (tries.mayBeThere) Removed.Unsure else Removed.NotMade

    suspend fun prepare() = tries.prepare()

    suspend fun save(target: ContactSource, draft: ContactDraft): ContactCard {
        made?.let { there ->
            finish(there, target, draft)?.let { return it }
            takenAway = true
        }
        made = null
        val wanted = WantedContact(target, draft)
        val created = if (takenAway) tries.createAnew(wanted) else tries.create(wanted)
        takenAway = false
        return when (created) {
            is Created.Now -> created.value
            is Created.Before -> {
                made = Made(created.id, created.asked.target, created.asked.draft.takeIf { created.exact })
                save(target, draft)
            }
        }
    }

    /** The contact as the form says; null when it was taken away from where it is not wanted and is to be created. */
    private suspend fun finish(there: Made, target: ContactSource, draft: ContactDraft): ContactCard? {
        var elsewhere = there.source != target
        val moved = { id: String ->
            there.id = id
            there.has = null
        }
        val done = try {
            tries.onMade(there.id, moved) {
                val card = read(there)
                elsewhere = card.source != target
                // No route moves a contact.
                if (elsewhere) card.also { takeAway(there, it) } else bring(there, card, draft)
            }
        } catch (e: CannotTellException) {
            made = null
            throw e
        }
        if (elsewhere) return null
        if (done == null) {
            made = null
            // Our own delete did it, whatever was heard of it.
            if (!there.leaving) throw CreatedThenDeletedException()
        }
        return done
    }

    private suspend fun takeAway(there: Made, card: ContactCard) = try {
        repository.delete(card)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        if (e.leavesDoubt()) there.leaving = true
        throw e
    }

    /** Read again each time: an address book only takes a change of the version it has. */
    private suspend fun read(there: Made): ContactCard = try {
        repository.get(there.source, there.id)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        throw if (e.meansNoServer() && (e as? ApiException)?.status != 404) LookFailedException(e) else e
    }

    private suspend fun bring(there: Made, card: ContactCard, draft: ContactDraft): ContactCard {
        // It is there, and stays.
        there.leaving = false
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
