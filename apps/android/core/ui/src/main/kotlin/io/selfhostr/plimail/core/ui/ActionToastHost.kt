package io.selfhostr.plimail.core.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space

/** The text of a [ToastText], from the strings of the module that posted it. */
@Composable
fun ToastText.resolve(): String = if (count > 1 && many != 0) stringResource(many, count) else stringResource(res)

/**
 * The toast of [UndoCenter], over the whole app: what was done, « Annuler » while it can be taken back, and
 * a thin bar for the time left (as the web). It closes itself at the end of its time.
 */
@Composable
fun ActionToastHost(center: UndoCenter, modifier: Modifier = Modifier) {
    val toast by center.toast.collectAsStateWithLifecycle()
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.BottomCenter) {
        AnimatedVisibility(
            visible = toast != null,
            enter = fadeIn() + slideInVertically { it / 2 },
            exit = fadeOut() + slideOutVertically { it / 2 },
        ) {
            // The last toast stays drawn while it slides out.
            val shown = remember { mutableLast<ActionToast>() }
            toast?.let { shown.value = it }
            shown.value?.let { ActionToastView(it, onUndo = { center.undo() }, onTimeout = { center.dismiss(it.id) }) }
        }
    }
}

private class Last<T>(var value: T? = null)

private fun <T> mutableLast() = Last<T>()

@Composable
fun ActionToastView(toast: ActionToast, onUndo: () -> Unit, onTimeout: () -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    val left = remember(toast.id) { Animatable(1f) }
    LaunchedEffect(toast.id) {
        left.animateTo(0f, tween(toast.durationMs.toInt(), easing = LinearEasing))
        onTimeout()
    }
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.ink,
        shadowElevation = 6.dp,
        modifier = modifier.padding(horizontal = Space.s8).fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
    ) {
        Column {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = Space.s8, end = Space.s2),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    toast.text.resolve(),
                    style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium),
                    color = colors.canvas,
                    modifier = Modifier.weight(1f).padding(vertical = Space.s4),
                )
                if (toast.undoable) {
                    TextButton(onClick = onUndo, modifier = Modifier.heightIn(min = Size.touch)) {
                        Text(
                            stringResource(R.string.toast_undo),
                            style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.SemiBold),
                            color = colors.canvas,
                        )
                    }
                }
            }
            Box(Modifier.fillMaxWidth().height(2.dp)) {
                Box(
                    Modifier.fillMaxWidth(left.value).height(2.dp).clip(RoundedCornerShape(1.dp))
                        .background(colors.canvas.copy(alpha = 0.5f)),
                )
            }
        }
    }
}
