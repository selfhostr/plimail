package io.selfhostr.plimail.feature.contacts

import androidx.annotation.StringRes
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import javax.inject.Inject
import javax.inject.Singleton

/** What the person must know of the contact [name], whose form was left before its save ended. */
data class ContactNotice(
    val kind: Kind,
    val name: String,
    /** The record of the move it tells about, which opens the contact again ([io.selfhostr.plimail.core.auth.KeptMoves]). */
    val move: String? = null,
) {
    /** With what to do of the contact, rather than only a cross. */
    val lost: Boolean get() = move != null && (kind == Kind.Removed || kind == Kind.RemovedUnsure)

    /** The words of [Kind.message] ask to type it again: not when it can be opened. */
    @get:StringRes
    val message: Int get() = when {
        !lost -> kind.message
        kind == Kind.Removed -> R.string.contacts_notice_move_removed
        else -> R.string.contacts_notice_move_unsure
    }

    enum class Kind(@StringRes val message: Int) {
        /** Deleted from where it was, and not where it is wanted. */
        Removed(R.string.contacts_notice_removed),

        /** The same, and its creation there had no answer. */
        RemovedUnsure(R.string.contacts_notice_removed_unsure),

        /** The save may have been done, or a part of it. */
        SaveUnsure(R.string.contacts_notice_save_unsure),

        /** It was to go to another address book, and is still in its first one. */
        Untouched(R.string.contacts_notice_move_untouched),

        /** It is in no address book yet, and goes to the one chosen by itself. */
        UnderWay(io.selfhostr.plimail.core.ui.R.string.move_under_way),
    }
}

/** The banners over the contacts list, kept until each is dismissed. */
@Singleton
class ContactNotices @Inject constructor() {
    private val _all = MutableStateFlow<List<ContactNotice>>(emptyList())
    val all: StateFlow<List<ContactNotice>> = _all.asStateFlow()

    fun say(notice: ContactNotice) = _all.update { all ->
        all.filterNot { it == notice || it.move != null && it.move == notice.move } + notice
    }

    /** The move [id] is over: nothing is left to do about it. */
    fun over(id: String) = _all.update { all -> all.filterNot { it.move == id } }

    fun dismiss(notice: ContactNotice) = _all.update { it - notice }

    /** The person left: the next one is told nothing of theirs. */
    fun forget() {
        _all.value = emptyList()
    }
}
