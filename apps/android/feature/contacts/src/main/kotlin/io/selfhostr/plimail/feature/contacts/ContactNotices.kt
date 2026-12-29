package io.selfhostr.plimail.feature.contacts

import androidx.annotation.StringRes
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import javax.inject.Inject
import javax.inject.Singleton

/** What the person must know of the contact [name], whose form was left before its save ended. */
data class ContactNotice(val kind: Kind, val name: String) {
    enum class Kind(@StringRes val message: Int) {
        /** Deleted from where it was, and not where it is wanted. */
        Removed(R.string.contacts_notice_removed),

        /** The same, and its creation there had no answer. */
        RemovedUnsure(R.string.contacts_notice_removed_unsure),

        /** The save may have been done, or a part of it. */
        SaveUnsure(R.string.contacts_notice_save_unsure),
    }
}

/** The banners over the contacts list, kept until each is dismissed. */
@Singleton
class ContactNotices @Inject constructor() {
    private val _all = MutableStateFlow<List<ContactNotice>>(emptyList())
    val all: StateFlow<List<ContactNotice>> = _all.asStateFlow()

    fun say(notice: ContactNotice) = _all.update { it - notice + notice }

    fun dismiss(notice: ContactNotice) = _all.update { it - notice }

    /** The person left: the next one is told nothing of theirs. */
    fun forget() {
        _all.value = emptyList()
    }
}
