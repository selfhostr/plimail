package io.selfhostr.plimail

import android.content.Context
import android.content.Intent
import androidx.annotation.StringRes
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SkipReason
import io.selfhostr.plimail.feature.chat.ShareWork
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

internal sealed interface ShareCopy {
    data object Copying : ShareCopy
    data class Ready(val id: String) : ShareCopy
    data class Nothing(@param:StringRes val message: Int) : ShareCopy
}

/**
 * The copy of one share, for [ShareEntryActivity]. It belongs to the process, not to the activity: the system destroys an
 * activity left out of the recents soon after the user goes home, in the middle of a large file. The file being read is
 * open already and is read to its end; the outcome is then told by a notification, and by the app at its next opening.
 * Main thread only.
 */
internal class ShareCopying(private val app: Context) {
    private val store = ShareStore.of(app)
    private val _state = MutableStateFlow<ShareCopy>(ShareCopy.Copying)
    val state: StateFlow<ShareCopy> = _state.asStateFlow()
    private var job: Job? = null
    private var left = false
    private var told = false

    /** The copy made, not handed over yet. */
    val readyId: String? get() = (_state.value as? ShareCopy.Ready)?.id?.takeUnless { told }

    /** [madeBefore]: the copy a killed instance of the activity had made. */
    fun start(intent: Intent?, madeBefore: String?) {
        if (madeBefore != null) {
            // Gone or shown since: the app itself opens then, without a second copy.
            _state.value = ShareCopy.Ready(madeBefore)
            return
        }
        val request = ShareRequest.parse(intent)
        if (request == null) {
            _state.value = ShareCopy.Nothing(R.string.share_nothing)
            return
        }
        job = scope.launch {
            val copied = try {
                ShareImport(app, store).run(request)
            } catch (_: java.io.IOException) {
                ShareCopied.Nothing(SkipReason.NoSpace)
            }
            if (copied is ShareCopied.Item) ShareWork.expireLater(app, copied.id)
            _state.value = when (copied) {
                is ShareCopied.Item -> ShareCopy.Ready(copied.id)
                is ShareCopied.Nothing -> ShareCopy.Nothing(copied.reason.message)
            }
            if (left) tell()
        }
    }

    /** The activity said how it ended, or opened the app on it. */
    fun handedOver() {
        told = true
    }

    /** « Annuler », or back: the user gives it up. */
    fun cancel() {
        readyId?.let(store::deleteUnopened)
        told = true
        job?.cancel()
    }

    /** The activity is gone, for any other reason. */
    fun leave() {
        left = true
        if (_state.value != ShareCopy.Copying) tell()
    }

    private fun tell() {
        if (told) return
        told = true
        when (val end = _state.value) {
            ShareCopy.Copying -> Unit
            is ShareCopy.Ready -> if (store.item(end.id)?.toOpen == true) ShareWork.ready(app, end.id)
            is ShareCopy.Nothing -> store.lose()
        }
    }

    private companion object {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    }
}

@get:StringRes
private val SkipReason?.message: Int
    get() = when (this) {
        SkipReason.StoreFull -> R.string.share_full
        SkipReason.Timeout -> R.string.share_timeout
        SkipReason.NoSpace -> R.string.share_no_space
        SkipReason.TooLarge -> R.string.share_too_heavy
        else -> R.string.share_nothing
    }
