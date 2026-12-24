package io.selfhostr.plimail.core.auth

import android.content.Context
import androidx.core.content.edit

/** Remembers, through the end of the process, that the server ended the session: it may happen with no screen to say it. */
interface EndedNotice {
    var ended: Boolean
}

class InMemoryEndedNotice(override var ended: Boolean = false) : EndedNotice

class SharedPreferencesEndedNotice(context: Context) : EndedNotice {
    private val prefs = context.getSharedPreferences("plimail.session.ended", Context.MODE_PRIVATE)

    override var ended: Boolean
        get() = prefs.getBoolean("ended", false)
        set(v) = prefs.edit(commit = true) { putBoolean("ended", v) }
}
