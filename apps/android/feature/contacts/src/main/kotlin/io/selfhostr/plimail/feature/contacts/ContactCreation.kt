package io.selfhostr.plimail.feature.contacts

import io.selfhostr.plimail.core.auth.HeldMove
import io.selfhostr.plimail.core.auth.KeptMove
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.MoveEnd
import io.selfhostr.plimail.core.auth.MoveKind
import io.selfhostr.plimail.core.auth.MoveNotKeptException
import io.selfhostr.plimail.core.auth.MoveStep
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
import io.selfhostr.plimail.core.network.UnfinishedMoves
import io.selfhostr.plimail.core.network.leavesDoubt
import io.selfhostr.plimail.core.network.meansNoServer
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

/** A new contact as the form says it, and where it goes. */
@Serializable
internal data class WantedContact(@Serializable(with = ContactSourceSerializer::class) val target: ContactSource, val draft: ContactDraft)

/**
 * The creation of one contact, from the first "save" of its form until the server has it as the form says. A creation
 * whose answer was lost never makes a second contact ([CreateOnce]); one that arrived with what the form said then is
 * brought to what it says now.
 *
 * What it deletes to make it elsewhere is first written on the phone ([HeldMove]); [from]: such a record of before, opened
 * again.
 */
internal class ContactCreation(
    private val repository: ContactsRepository,
    keys: CreateKeys,
    times: CreateTimes,
    private val moves: UnfinishedMoves,
    kept: KeptMoves,
    from: KeptMove? = null,
) {
    /**
     * On the server. [has]: what it is there, null when that is not known. [source]: where, or another address book.
     * [leaving]: its deletion was asked, to make it elsewhere, and had no answer.
     */
    private class Made(var id: String, val source: ContactSource, var has: ContactDraft?, var leaving: Boolean = false)

    private var made: Made? = null
    private val record = HeldMove(kept, MoveKind.Contact, WantedContact.serializer(), from) { it.draft.label }
    private val tries: CreateOnce<WantedContact, ContactCard> =
        CreateOnce(keys, times, SentWithoutAnswer(times.settleMs) { repository.idsOf(it.target, it.draft) }, idOf = { it.id }, sending = record::sending) { wanted, key ->
            repository.create(wanted.target, wanted.draft, key)
        }

    /** The server has the contact, or may have it. */
    val mayBeThere: Boolean get() = made != null || tries.mayBeThere

    private var takenAway = false

    /** Nobody could tell what became of the contact of [KeptMove]. */
    private var unsure = false

    /** The contact was deleted from where it was, and is not known to be where it is wanted yet. */
    val removed: Removed? get() = if (!takenAway) null else if (tries.mayBeThere || unsure) Removed.Unsure else Removed.NotMade

    /** The record of the contact it deleted, while there is one. */
    val move: String? get() = record.id

    init {
        if (from != null) {
            tries.resume(record.earlier(from))
            if (from.end == MoveEnd.Untouched) {
                made = Made(from.original.id, ContactSource.of(from.original.place ?: ContactSource.LOCAL_KEY), has = null)
            } else {
                takenAway = true
                unsure = from.end == MoveEnd.Unsure
            }
        }
    }

    /** The form is closed; what it deleted and did not make goes on without it. */
    fun close() = record.close()

    suspend fun prepare() = tries.prepare()

    /**
     * [left]: how a save that deleted the contact to make it elsewhere ended (null: well), when its form was left meanwhile.
     * Any other save ends with its form.
     */
    suspend fun save(target: ContactSource, draft: ContactDraft, left: (Exception?) -> Unit = {}): ContactCard =
        record.during { saveNow(WantedContact(target, draft), left) }

    private suspend fun saveNow(wanted: WantedContact, left: (Exception?) -> Unit): ContactCard {
        made?.let { there ->
            when (val end = finish(there, wanted)) {
                is End.Done -> {
                    record.erase()
                    return end.card
                }
                is End.Elsewhere -> return moves.toTheEnd(left) {
                    record.during {
                        takeAway(there, end.card, wanted)
                        createAnew(wanted, left)
                    }
                }
                End.TakenAway -> {
                    takenAway = true
                    keepAnyway(there, wanted)
                }
            }
        }
        if (takenAway) return moves.toTheEnd(left) { record.during { createAnew(wanted, left) } }
        made = null
        return use(tries.create(wanted), wanted, left)
    }

    /** Gone without this form: nothing is lost by its delete, but what it says is only here. */
    private suspend fun keepAnyway(there: Made, wanted: WantedContact) {
        if (record.id != null) return
        try {
            record.begin(there.id, there.source.key, made = null, wanted, tries.nextKey(), MoveStep.Deleted)
        } catch (_: MoveNotKeptException) {
            // Not created either, it would be lost for sure.
        }
    }

    private suspend fun createAnew(wanted: WantedContact, left: (Exception?) -> Unit): ContactCard {
        made = null
        takenAway = true
        unsure = false
        val created = try {
            tries.createAnew(wanted)
        } catch (e: CreatedThenDeletedException) {
            // Somebody else's delete, no longer ours.
            takenAway = false
            record.gone()
            throw e
        } catch (e: CannotTellException) {
            takenAway = false
            throw e
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!tries.mayBeThere) record.nothingSent()
            throw e
        }
        takenAway = false
        return use(created, wanted, left)
    }

    private suspend fun use(created: Created<WantedContact, ContactCard>, wanted: WantedContact, left: (Exception?) -> Unit): ContactCard = when (created) {
        is Created.Now -> created.value.also { record.erase() }
        is Created.Before -> {
            made = Made(created.id, created.asked.target, created.asked.draft.takeIf { created.exact })
            save(wanted.target, wanted.draft, left)
        }
    }

    private sealed interface End {
        data class Done(val card: ContactCard) : End

        /** No route moves a contact: this [card] is to be deleted, and made where it is wanted. */
        data class Elsewhere(val card: ContactCard) : End

        /** Our own delete did it, whatever was heard of it. */
        data object TakenAway : End
    }

    /** The contact as the form says, where it can be changed. */
    private suspend fun finish(there: Made, wanted: WantedContact): End = onContact(there) {
        val card = read(there)
        if (card.source != wanted.target) End.Elsewhere(card) else End.Done(bring(there, card, wanted.draft))
    } ?: run {
        made = null
        if (!there.leaving && there.source == wanted.target) {
            record.gone()
            throw CreatedThenDeletedException()
        }
        End.TakenAway
    }

    /** Null: it is deleted. */
    private suspend fun <R : Any> onContact(there: Made, act: suspend () -> R): R? {
        val moved = { id: String ->
            there.id = id
            there.has = null
        }
        return try {
            tries.onMade(there.id, moved) { act() }
        } catch (e: CannotTellException) {
            made = null
            throw e
        }
    }

    private suspend fun takeAway(there: Made, card: ContactCard, wanted: WantedContact) {
        // On the disk before the delete leaves.
        record.begin(there.id, there.source.key, tries.madeBy, wanted, tries.nextKey())
        try {
            onContact(there) { repository.delete(if (there.id == card.id) card else read(there)) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e.leavesDoubt()) there.leaving = true
            if (!there.leaving) record.refused(e)
            throw e
        }
        record.deleted()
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
