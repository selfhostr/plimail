package io.selfhostr.plimail.feature.chat

import android.content.Context
import android.graphics.drawable.Animatable as DrawableAnimatable
import android.graphics.drawable.Drawable
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.widget.ImageView
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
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

/** False when the system's animator duration scale is 0 (animations off, reduced motion) or the battery saver is on. */
internal fun animationsAllowed(context: Context): Boolean {
    val scale = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    val saver = (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isPowerSaveMode == true
    return motionAllowed(scale, saver)
}

/** The animation of one emoji now playing: [n] tells the plays apart, so that each one starts from its first frame. */
private class EmojiRun(val n: Int, val drawable: Drawable)

/**
 * The emoji of an emoji-only message, large, as the web's `BigEmoji`: each in its own box, 56 dp (1 to 3) or 40 dp (4 to
 * 10). When [messageId] just arrived live and when an emoji is touched, it plays the instance's animated file (twice,
 * then the still emoji is back); without a file, an older server, a system that cannot decode it, or with motion off
 * (animator scale 0, battery saver), the still emoji with its small pop (on arrival) or bounce (on a touch), or nothing
 * at all when motion is off. A reaction added to the message makes the whole line pulse. The text and its TalkBack
 * reading are the message's own.
 */
@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
internal fun EmojiOnlyText(
    text: String,
    size: EmojiSize,
    messageId: String,
    reactionCount: Int,
    onLongClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val box = size.box() ?: return
    val glyphs = remember(text) { emojiGlyphs(text) }
    val context = LocalContext.current
    val arrivals = LocalLiveArrivals.current
    val scale = remember { Animatable(1f) }
    val arrives = remember(messageId) { arrivals?.claim(messageId) == true }
    // A reaction added to this message: a pulse. Not on the first composition, nor when one is taken off.
    val previous = remember(messageId) { intArrayOf(reactionCount) }
    LaunchedEffect(reactionCount) {
        val added = reactionCount > previous[0]
        previous[0] = reactionCount
        if (added && animationsAllowed(context)) {
            scale.animateTo(1.25f, spring(stiffness = Spring.StiffnessMedium))
            scale.animateTo(1f, spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMediumLow))
        }
    }
    FlowRow(
        modifier = modifier.graphicsLayer { scaleX = scale.value; scaleY = scale.value },
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        glyphs.forEachIndexed { i, glyph ->
            key(i, glyph) { EmojiGlyph(glyph, box, arrives, onLongClick) }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun EmojiGlyph(glyph: String, box: EmojiBox, arrives: Boolean, onLongClick: () -> Unit) {
    val context = LocalContext.current
    val media = LocalChatMedia.current
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val pop = remember { Animatable(1f) }
    var current by remember { mutableStateOf<EmojiRun?>(null) }
    val plays = remember { intArrayOf(0) }
    val job = remember { arrayOfNulls<Job>(1) }
    // The boxes follow the user's font size, as the web's follow the text size: sp, not dp.
    val boxDp = with(density) { box.boxDp.sp.toDp() }
    val px = with(density) { boxDp.roundToPx() }
    val fontSp = box.fontDp.sp
    var shrink by remember(glyph) { mutableStateOf(1f) }
    DisposableEffect(Unit) {
        onDispose {
            // An edit or a scroll away: the animation under way stops.
            job[0]?.cancel()
            (current?.drawable as? DrawableAnimatable)?.stop()
        }
    }

    // One play: the instance's file when it has one for this emoji, else the still emoji's small movement.
    suspend fun play(onArrival: Boolean) {
        if (!animationsAllowed(context)) return
        val index = media.animatedEmojis()
        val name = emojiAnimationName(glyph, index)
        val drawable = name?.let { media.emojiAnimation(it, px) }
        if (drawable != null && name != null) {
            val n = ++plays[0]
            current = EmojiRun(n, drawable)
            try {
                delay(emojiPlayMs(index.getValue(name)))
            } finally {
                (drawable as? DrawableAnimatable)?.stop()
                if (current?.n == n) current = null
            }
        } else if (onArrival) {
            pop.snapTo(0.3f)
            pop.animateTo(1f, spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessLow))
        } else {
            pop.animateTo(0.8f, spring(stiffness = Spring.StiffnessMedium))
            pop.animateTo(1f, spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMediumLow))
        }
    }

    fun start(onArrival: Boolean) {
        job[0]?.cancel()
        job[0] = scope.launch { play(onArrival) }
    }
    if (arrives) LaunchedEffect(Unit) { start(onArrival = true) }

    val playing = current
    Box(
        Modifier.size(boxDp).graphicsLayer { scaleX = pop.value; scaleY = pop.value }
            .combinedClickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onLongClick = onLongClick,
                onClick = { start(onArrival = false) },
            ),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            glyph,
            style = TextStyle(fontSize = fontSp * shrink, lineHeight = fontSp * shrink),
            softWrap = false,
            maxLines = 1,
            overflow = TextOverflow.Visible,
            // A sequence this phone draws wider than its box (an emoji it does not know, drawn as several) shrinks to fit.
            onTextLayout = { layout -> if (layout.size.width > px && px > 0) shrink = (shrink * px / layout.size.width).coerceAtLeast(0.3f) },
            modifier = Modifier.wrapContentSize(unbounded = true).graphicsLayer { alpha = if (playing != null) 0f else 1f },
        )
        if (playing != null) {
            key(playing.n) {
                AndroidView(
                    factory = { ImageView(it).apply { scaleType = ImageView.ScaleType.FIT_CENTER; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO } },
                    update = { view ->
                        if (view.drawable !== playing.drawable) {
                            view.setImageDrawable(playing.drawable)
                            (playing.drawable as? DrawableAnimatable)?.start()
                        }
                    },
                    modifier = Modifier.matchParentSize(),
                )
            }
        }
    }
}
