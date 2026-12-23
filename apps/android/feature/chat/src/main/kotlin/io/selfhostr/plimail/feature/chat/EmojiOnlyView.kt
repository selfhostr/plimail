package io.selfhostr.plimail.feature.chat

import android.content.Context
import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

/**
 * Knows which message of a thread arrived while it was open. The first newest message seen is the baseline (history);
 * a different newest one afterwards is live. A message plays its arrival once: scrolling it out and back does not replay.
 */
internal class LiveArrivals {
    private var baseline: String? = null
    private var live: String? = null
    private val played = HashSet<String>()

    /** Call with the id of the newest message on each composition: it is idempotent. */
    fun observe(newestId: String?) {
        if (newestId == null) return
        val first = baseline
        if (first == null) baseline = newestId else if (newestId != first) live = newestId
    }

    /** True once, for the live message. */
    fun claim(id: String): Boolean = id == live && played.add(id)
}

internal val LocalLiveArrivals = compositionLocalOf<LiveArrivals?> { null }

/** Provides the arrival tracker of a thread to its bubbles. */
@Composable
internal fun ProvideLiveArrivals(newestId: String?, content: @Composable () -> Unit) {
    val arrivals = remember { LiveArrivals() }
    arrivals.observe(newestId)
    CompositionLocalProvider(LocalLiveArrivals provides arrivals, content = content)
}

/** False when the system's animator duration scale is 0 (animations off, reduced motion). */
internal fun animationsAllowed(context: Context): Boolean =
    Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f

/** Size in sp of an emoji-only message, or null for an ordinary text. Scales with the user's font size. */
internal fun EmojiSize.sizeSp(): Int? = when (this) {
    EmojiSize.VeryLarge -> 56
    EmojiSize.Large -> 36
    EmojiSize.Ordinary -> null
}

/**
 * The text of an emoji-only message, large. It pops in when [messageId] just arrived live, bounces on a touch and
 * pulses when [reactionCount] goes up. The text and its TalkBack reading are the message's own.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun EmojiOnlyText(
    text: String,
    size: EmojiSize,
    messageId: String,
    reactionCount: Int,
    onLongClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val base = size.sizeSp() ?: return
    val context = LocalContext.current
    val animate = remember { animationsAllowed(context) }
    val arrivals = LocalLiveArrivals.current
    val scale = remember { Animatable(1f) }
    val scope = rememberCoroutineScope()
    val arrives = remember(messageId) { animate && arrivals?.claim(messageId) == true }
    if (arrives) {
        LaunchedEffect(messageId) {
            scale.snapTo(0.3f)
            scale.animateTo(1f, spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessLow))
        }
    }
    suspend fun bump(to: Float) {
        scale.animateTo(to, spring(stiffness = Spring.StiffnessMedium))
        scale.animateTo(1f, spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMediumLow))
    }
    // A reaction added to this message: a pulse. Not on the first composition, nor when one is taken off.
    val previous = remember(messageId) { intArrayOf(reactionCount) }
    LaunchedEffect(reactionCount) {
        val added = reactionCount > previous[0]
        previous[0] = reactionCount
        if (added && animate) bump(1.25f)
    }
    Text(
        text.trim(),
        style = TextStyle(fontSize = base.sp, lineHeight = (base * 1.2f).sp),
        modifier = modifier
            .graphicsLayer { scaleX = scale.value; scaleY = scale.value }
            .combinedClickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onLongClick = onLongClick,
                onClick = { if (animate) scope.launch { bump(0.8f) } },
            ),
    )
}
