package io.selfhostr.plimail

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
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
import io.selfhostr.plimail.feature.chat.ShareWork
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Where « Partager » of any app lands. The system lets this activity alone read what is shared, for as long as it lives:
 * it copies everything into private storage, hands the copy's id to [MainActivity] ([ShareHandOff]) and finishes. It
 * shows only that it is copying: no conversation, no account.
 */
class ShareEntryActivity : ComponentActivity() {
    private val copy: ShareEntryViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        copy.start(applicationContext, intent)
        setContent { PlimailTheme(dark = isSystemInDarkTheme()) { CopyingCard(onCancel = ::finish) } }
        lifecycleScope.launch {
            // Started only: from the background the system would not let it open the app.
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                copy.state.collect { state ->
                    when (state) {
                        ShareCopy.Copying -> Unit
                        is ShareCopy.Ready -> {
                            startActivity(ShareHandOff.intentFor(this@ShareEntryActivity, state.id))
                            copy.handedOver()
                            finish()
                        }
                        ShareCopy.Nothing -> {
                            Toast.makeText(this@ShareEntryActivity, R.string.share_nothing, Toast.LENGTH_LONG).show()
                            finish()
                        }
                    }
                }
            }
        }
    }
}

internal sealed interface ShareCopy {
    data object Copying : ShareCopy
    data class Ready(val id: String) : ShareCopy
    data object Nothing : ShareCopy
}

/** The copy itself: it goes on through a rotation, and stops with the activity. */
internal class ShareEntryViewModel : ViewModel() {
    private var store: ShareStore? = null
    private val _state = MutableStateFlow<ShareCopy>(ShareCopy.Copying)
    val state: StateFlow<ShareCopy> = _state.asStateFlow()
    private var started = false
    private var ready: String? = null

    fun start(app: Context, intent: Intent?) {
        if (started) return
        started = true
        val store = ShareStore.of(app)
        this.store = store
        val request = ShareRequest.parse(intent)
        if (request == null) {
            _state.value = ShareCopy.Nothing
            return
        }
        viewModelScope.launch {
            val id = try {
                ShareImport(app, store).run(request)
            } catch (_: java.io.IOException) {
                null
            }
            if (id != null) ShareWork.expireLater(app, id)
            ready = id
            _state.value = if (id != null) ShareCopy.Ready(id) else ShareCopy.Nothing
        }
    }

    fun handedOver() {
        ready = null
    }

    override fun onCleared() {
        ready?.let { store?.delete(it) }
    }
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
