package io.selfhostr.plimail.core.designsystem

import android.content.Context
import android.graphics.drawable.Animatable2
import android.graphics.drawable.AnimatedImageDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.widget.ImageView
import androidx.annotation.RequiresApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.runtime.getValue
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.produceState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * Where the decorations come from. The chat module implements it (it has the session and the picture cache) and the
 * app hands it over, as `RoomPhotos` does for the rooms; the images only ever come from the instance.
 */
interface DecorationSource {
    /** Who wears what; [DecorationBook.EMPTY] until it is read, and when the server has no decorations. */
    val book: StateFlow<DecorationBook>

    /** The image, or null when it cannot be read (unknown id, 404, offline): the photo is then drawn as it is. */
    suspend fun image(id: String, big: Boolean, version: String): ImageBitmap?

    /** [image] when it is in memory already: an avatar that comes on screen is drawn with its frame at once, not a moment later. */
    fun imageNow(id: String, big: Boolean, version: String): ImageBitmap? = null

    /** Whether [id] has animated images on the server (`features.decorations.animated`); false for an older server. */
    fun hasAnimation(id: String): Boolean = false

    /**
     * A new, stopped drawable of the animated image of [id], decoded at most [px] on its long side, for one play; null when
     * there is none, it cannot be read, it is refused from its header or the system cannot play it (before Android 9). The
     * caller plays it once and lets it go. The still image is always there under it: a null changes nothing.
     */
    suspend fun animation(id: String, big: Boolean, version: String, px: Int): Drawable? = null

    /** Reads the directory again if it is old enough, or at once when [force]; never throws. */
    suspend fun refresh(force: Boolean = false)

    /** Forgets everything (sign-out, another account). */
    fun reset()
}

/**
 * Null (previews, tests, and every screen outside the Messagerie) draws no decoration: it is provided by
 * [MessagerieDecorations] only, from the app's [LocalDecorationHost].
 */
val LocalDecorations = staticCompositionLocalOf<DecorationSource?> { null }

/** The app's source of decorations, kept current by the app; screens do not read it, they ask [MessagerieDecorations]. */
val LocalDecorationHost = staticCompositionLocalOf<DecorationSource?> { null }

/** The decoration around the photo shows only in the Messagerie, its calls and its call bar: they are wrapped in this. */
@Composable
fun MessagerieDecorations(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalDecorations provides LocalDecorationHost.current, content = content)
}

/** A decoration ready to draw around an avatar. */
@Immutable
class AvatarDecoration(
    val image: ImageBitmap,
    val diameter: Dp,
    val id: String = "",
    val big: Boolean = false,
    val version: String = "",
)

/**
 * The decoration of a member ([userId]) for an avatar of [sizeDp], once its image is in hand; null for none, an
 * unknown id, a missing feature (or a screen outside the Messagerie), an image not loaded or a size under the minimum.
 * The avatar is drawn as usual then, without a gap.
 */
@Composable
fun rememberAvatarDecoration(sizeDp: Int, userId: String?): AvatarDecoration? {
    val source = LocalDecorations.current
    val book by (source?.book ?: EMPTY_BOOK).collectAsState()
    val id = decorationFor(book, userId, sizeDp.toFloat())
    val version = book.version
    val big = usesBigImage(sizeDp.toFloat())
    // The image is kept with what it was read for: an avatar that changes person (a mail shown in place of another)
    // never wears the frame of the one before while its own is read, and a late answer for the old one is not shown.
    val read by produceState<Pair<Triple<String, Boolean, String>, ImageBitmap?>?>(null, source, id, big, version) {
        value = if (source == null || id == null || version == null) null
        else Triple(id, big, version).let { key -> key to source.image(id, big, version) }
    }
    val kept = remember(source, id, big, version) { if (id == null || version == null) null else source?.imageNow(id, big, version) }
    val loaded = read?.takeIf { it.first == Triple(id, big, version) }?.second ?: kept
    if (id == null || loaded == null || version == null) return null
    return AvatarDecoration(loaded, decorationDiameter(sizeDp.toFloat(), id).dp, id, big, version)
}

private val EMPTY_BOOK = kotlinx.coroutines.flow.MutableStateFlow(DecorationBook.EMPTY)

/**
 * The frame: centred on the photo, larger than it ([DECORATION_REACH] at most sideways), taking no room and catching no touch (an image has no pointer input),
 * unknown to TalkBack. Put it after the photo and before the status dot.
 */
@Composable
fun BoxScope.DecorationFrame(decoration: AvatarDecoration?, playOnOpen: Boolean = false) {
    if (decoration == null) return
    // The still ring is drawn all the time except while the animation moves (the animation is transparent).
    var stillShown by remember { mutableStateOf(true) }
    Image(
        decoration.image,
        contentDescription = null,
        modifier = Modifier.align(Alignment.Center).requiredSize(decoration.diameter).graphicsLayer { alpha = if (stillShown) 1f else 0f }.testTag("avatarFrame"),
        contentScale = ContentScale.Fit,
    )
    // Only where the caller says so (a person's card): never in a list, a conversation or a call.
    if (playOnOpen) {
        DecorationPlayOnce(decoration.id, decoration.version, decoration.diameter, trigger = Unit, onStill = { stillShown = it }, modifier = Modifier.align(Alignment.Center))
    }
}

private val onePlay = OnePlay()

/** Longest a play is waited for: a drawable that never ends (a view that is not drawn) is let go after this. */
private const val PLAY_LIMIT_MS = 15_000L

/**
 * Plays the animated image of decoration [id] once over the still one drawn under it, then removes it: at first, and each
 * time [trigger] changes. The animation is transparent, so the still ring must not show beside it: the animation is first
 * put on screen stopped (its first frame is the still ring, drawn over it), and in the frame it starts [onStill] says
 * `false` (the caller stops drawing the still ring); when it ends [onStill] says `true` and the animation goes in the same
 * frame, so nothing blinks at either moment. Nothing when the phone's animations are off or in battery saver (nothing is
 * even read then), the server has no animation for it, the ring is drawn larger than the file (never blown up), it cannot
 * be read, or before Android 9: the still ring stays alone, as before. One animation at a time in the app; it is stopped
 * and let go when the composable leaves.
 */
@Composable
fun DecorationPlayOnce(
    id: String?,
    version: String?,
    diameter: Dp,
    trigger: Any?,
    onStill: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val source = LocalDecorations.current
    val context = LocalContext.current
    val px = with(LocalDensity.current) { diameter.roundToPx() }
    val still by rememberUpdatedState(onStill)
    var playing by remember { mutableStateOf<Drawable?>(null) }
    LaunchedEffect(id, px, trigger) {
        playing = null
        if (id == null || version == null || source == null || !canPlayDecoration(Build.VERSION.SDK_INT)) return@LaunchedEffect
        val big = decorationAnimBig(px) ?: return@LaunchedEffect
        if (!source.hasAnimation(id) || !motionAllowed(context)) return@LaunchedEffect
        val drawable = source.animation(id, big, version, px) ?: return@LaunchedEffect
        // The setting may have been turned on while the file was coming.
        if (!motionAllowed(context)) return@LaunchedEffect
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && drawable is AnimatedImageDrawable) {
            playOnce(drawable, show = { playing = it }, still = { still(it) })
        }
    }
    playing?.let { drawable ->
        AndroidView(
            factory = { ImageView(it).apply { scaleType = ImageView.ScaleType.FIT_CENTER; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO } },
            update = { view -> if (view.tag !== drawable) { view.tag = drawable; view.setImageDrawable(drawable) } },
            modifier = modifier.requiredSize(diameter),
        )
    }
}

/**
 * [show]s [drawable] stopped (its first frame is the still ring), waits for it to be drawn, then in one step hides the
 * still ring ([still] false) and starts it; waits for its one turn to end (or for [PLAY_LIMIT_MS], or another play to take
 * over), then in one step draws the still ring again and lets the animation go.
 */
@RequiresApi(Build.VERSION_CODES.P)
private suspend fun playOnce(drawable: AnimatedImageDrawable, show: (Drawable?) -> Unit, still: (Boolean) -> Unit) {
    val owner = Any()
    drawable.repeatCount = 0
    try {
        show(drawable)
        // Composed, then laid out and drawn once with its first frame over the still ring.
        withFrameNanos { }
        withFrameNanos { }
        withTimeoutOrNull(PLAY_LIMIT_MS) {
            suspendCancellableCoroutine<Unit> { done ->
                drawable.registerAnimationCallback(object : Animatable2.AnimationCallback() {
                    override fun onAnimationEnd(d: Drawable?) {
                        if (done.isActive) done.resume(Unit)
                    }
                })
                onePlay.begin(owner) { if (done.isActive) done.resume(Unit) }
                still(false)
                drawable.start()
            }
        }
    } finally {
        drawable.stop()
        // The callback is not taken off: this runs inside its own call when the turn ends (the list it is in is being
        // walked), and clearAnimationCallbacks() fails on a drawable that never had one. The drawable is let go here.
        onePlay.end(owner)
        // Both at once: the still ring is back in the frame the animation leaves.
        still(true)
        show(null)
    }
}

private fun motionAllowed(context: Context): Boolean {
    val scale = Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    val saver = (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isPowerSaveMode == true
    return decorationMayMove(scale, saver)
}
