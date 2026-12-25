package io.selfhostr.plimail

import androidx.lifecycle.ViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.feature.compose.HeldReopen
import io.selfhostr.plimail.feature.compose.LocalDraftStore
import io.selfhostr.plimail.feature.compose.SendWatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.withContext
import javax.inject.Inject

/** The drafts a tap on « Rouvrir » (the notice of a send that did not go through) asks the navigation to open. */
@HiltViewModel
class ReopenViewModel @Inject constructor(private val sends: SendWatcher, private val locals: LocalDraftStore) : ViewModel() {
    val drafts: SharedFlow<HeldReopen> = sends.reopens

    private var kept: List<String>? = null

    /**
     * The next message that was open when the app ended, to open again as the web does; null when there is none. Each is
     * offered once per start: closed again without an end, it waits for the next one.
     */
    suspend fun nextKept(): String? {
        val waiting = kept ?: withContext(Dispatchers.IO) { sends.unfinished() }
        val next = waiting.firstOrNull { !locals.isHeld(it) }
        kept = waiting.filterNot { it == next }
        return next
    }
}
