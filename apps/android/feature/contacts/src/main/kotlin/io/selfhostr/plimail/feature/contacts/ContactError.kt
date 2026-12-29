package io.selfhostr.plimail.feature.contacts

import androidx.annotation.StringRes
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CannotTellException
import io.selfhostr.plimail.core.network.CreatedThenDeletedException
import io.selfhostr.plimail.core.network.LookFailedException
import io.selfhostr.plimail.core.network.StillNoAnswerException
import java.io.IOException

/** What went wrong, shown as one line; the server's English message is never shown as is. */
enum class ContactError(@StringRes val message: Int) {
    Network(R.string.contacts_error_network),
    Load(R.string.contacts_error_load),
    NotFound(R.string.contacts_error_not_found),
    Required(R.string.contacts_error_required),
    Duplicate(R.string.contacts_error_duplicate),
    Conflict(R.string.contacts_error_conflict),
    ReadOnlyBook(R.string.contacts_error_read_only_book),
    WritesOff(R.string.contacts_error_writes_off),
    Save(R.string.contacts_error_save),
    Delete(R.string.contacts_error_delete),

    /** Sent before without an answer, and the server cannot be asked whether it arrived. */
    Unchecked(R.string.contacts_error_unchecked),

    /** The same, and the server answers but cannot say. */
    CannotTell(R.string.contacts_error_cannot_tell),

    /** Several tries had no answer: saving again does not make a second one. */
    NoAnswer(R.string.contacts_error_no_answer),

    /** Created by an earlier try, then deleted: saving again creates it anew. */
    Deleted(R.string.contacts_error_deleted),
}

/** [fallback] for anything the routes do not tell apart (specs/api/contacts.md, specs/api/address-books.md). */
internal fun Throwable.toContactError(fallback: ContactError): ContactError {
    if (this is LookFailedException) return ContactError.Unchecked
    if (this is CannotTellException) return ContactError.CannotTell
    if (this is StillNoAnswerException) return ContactError.NoAnswer
    if (this is CreatedThenDeletedException) return ContactError.Deleted
    if (this is IOException) return ContactError.Network
    if (this !is ApiException) return fallback
    return when {
        payload?.code == "carddav_read_only" -> ContactError.WritesOff
        payload?.code == "read_only_book" -> ContactError.ReadOnlyBook
        payload?.code == "conflict" -> ContactError.Conflict
        status == 409 -> ContactError.Duplicate
        status == 404 -> ContactError.NotFound
        else -> fallback
    }
}
