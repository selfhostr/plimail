package io.selfhostr.plimail

import android.content.Context
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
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
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import kotlinx.coroutines.launch

/**
 * Where « Partager » of any app lands. The system lets this activity alone read what is shared, for as long as it lives:
 * it copies everything into private storage, opens [MainActivity] ([shareHandOff]) and finishes. It
 * shows only that it is copying: no conversation, no account.
 */
class ShareEntryActivity : ComponentActivity() {
    private val model: ShareEntryViewModel by viewModels()
    private lateinit var copy: ShareCopying

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        copy = model.copying(applicationContext) { it.start(intent, savedInstanceState?.getString(COPY_ID)) }
        val cancel = {
            copy.cancel()
            finish()
        }
        setContent {
            BackHandler(onBack = cancel)
            PlimailTheme(dark = isSystemInDarkTheme()) { CopyingCard(onCancel = cancel) }
        }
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
                            copy.handedOver()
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

/** Keeps the copy through a rotation. */
internal class ShareEntryViewModel : ViewModel() {
    private var copying: ShareCopying? = null

    fun copying(app: Context, start: (ShareCopying) -> Unit): ShareCopying = copying ?: ShareCopying(app).also {
        copying = it
        start(it)
    }

    override fun onCleared() {
        copying?.leave()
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
