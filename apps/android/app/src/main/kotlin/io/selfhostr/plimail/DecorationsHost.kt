package io.selfhostr.plimail

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.selfhostr.plimail.core.designsystem.DecorationSource
import io.selfhostr.plimail.core.designsystem.LocalDecorationHost
import kotlinx.coroutines.delay

/**
 * Keeps the directory of decorations current while the app is on screen and hands it to the Messagerie's screens (the
 * decoration shows nowhere else: see `MessagerieDecorations`). It is
 * read again every minute (the app has no chat socket for the `profile` event). [account] names who is signed in (null:
 * nobody), so that a sign-out or another account forgets the previous one's decorations at once.
 */
@Composable
internal fun ProvideDecorations(source: DecorationSource, account: String?, content: @Composable () -> Unit) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(source, account) {
        source.reset()
        if (account == null) return@LaunchedEffect
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                source.refresh()
                delay(REFRESH_MS)
            }
        }
    }
    CompositionLocalProvider(LocalDecorationHost provides source, content = content)
}

private const val REFRESH_MS = 60_000L
