package io.selfhostr.plimail

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SkipReason
import io.selfhostr.plimail.feature.chat.ShareWork
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Where « Partager » of any app lands. The system lets this activity alone read what is shared, for as long as it lives:
 * it copies everything into private storage, opens [MainActivity] ([shareHandOff]) and finishes. It
 * shows only that it is copying: no conversation, no account.
 */
class ShareEntryActivity : ComponentActivity() {
    private val copy: ShareEntryViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        copy.start(applicationContext, intent, savedInstanceState?.getString(COPY_ID))
        setContent { PlimailTheme(dark = isSystemInDarkTheme()) { CopyingCard(onCancel = ::finish) } }
        lifecycleScope.launch {
            // Started only: from the background the system would not let it open the app.
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                copy.state.collect { state ->
                    when (state) {
                        ShareCopy.Copying -> Unit
                        is ShareCopy.Ready -> {
                            startActivity(shareHandOff(this@ShareEntryActivity))
                            copy.handedOver()
                            finish()
                        }
                        is ShareCopy.Nothing -> {
                            Toast.makeText(this@ShareEntryActivity, state.message, Toast.LENGTH_LONG).show()
                            finish()
                        }
                    }
                }
            }
        }
    }

    /** Killed and started again before the hand-off: the copy made is used, not made twice. */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        copy.readyId?.let { outState.putString(COPY_ID, it) }
    }

    private companion object {
        const val COPY_ID = "copy"
    }
}

internal sealed interface ShareCopy {
    data object Copying : ShareCopy
    data class Ready(val id: String) : ShareCopy
    data class Nothing(@param:StringRes val message: Int) : ShareCopy
}

/** The copy itself: it goes on through a rotation, and stops with the activity. */
internal class ShareEntryViewModel : ViewModel() {
    private var store: ShareStore? = null
    private val _state = MutableStateFlow<ShareCopy>(ShareCopy.Copying)
    val state: StateFlow<ShareCopy> = _state.asStateFlow()
    private var started = false
    private var ready: String? = null
    val readyId: String? get() = ready

    /** [madeBefore]: the copy a killed instance of the activity had made. */
    fun start(app: Context, intent: Intent?, madeBefore: String? = null) {
        if (started) return
        started = true
        val store = ShareStore.of(app)
        this.store = store
        if (madeBefore != null) {
            // Gone or shown since: the app itself opens then, without a second copy.
            ready = madeBefore
            _state.value = ShareCopy.Ready(madeBefore)
            return
        }
        val request = ShareRequest.parse(intent)
        if (request == null) {
            _state.value = ShareCopy.Nothing(R.string.share_nothing)
            return
        }
        viewModelScope.launch {
            val copied = try {
                ShareImport(app, store).run(request)
            } catch (_: java.io.IOException) {
                ShareCopied.Nothing(SkipReason.NoSpace)
            }
            _state.value = when (copied) {
                is ShareCopied.Item -> {
                    ready = copied.id
                    ShareWork.expireLater(app, copied.id)
                    ShareCopy.Ready(copied.id)
                }
                is ShareCopied.Nothing -> ShareCopy.Nothing(copied.reason.message)
            }
        }
    }

    fun handedOver() {
        ready = null
    }

    /** Left before the hand-off: the copy goes, unless Plimail was opened by its icon meanwhile and showed it. */
    override fun onCleared() {
        ready?.let { store?.deleteUnopened(it) }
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

@Composable
private fun CopyingCard(onCancel: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        Row(
            Modifier.clip(RoundedCornerShape(16.dp)).background(colors.surface2).padding(start = 20.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(stringResource(R.string.share_copying), color = colors.ink)
            Box(Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onCancel).padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.share_cancel), color = colors.info)
            }
        }
    }
}
