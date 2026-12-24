package io.selfhostr.plimail.core.designsystem

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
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

/**
 * Where the decorations come from. The chat module implements it (it has the session and the picture cache) and the
 * app hands it over, as `RoomPhotos` does for the rooms; the images only ever come from the instance.
 */
interface DecorationSource {
    /** Who wears what; [DecorationBook.EMPTY] until it is read, and when the server has no decorations. */
    val book: StateFlow<DecorationBook>

    /** The image, or null when it cannot be read (unknown id, 404, offline): the photo is then drawn as it is. */
    suspend fun image(id: String, big: Boolean, version: String): ImageBitmap?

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

/** A decoration ready to draw around an avatar whose box is [boxDp] wide. */
@Immutable
class AvatarDecoration(val image: ImageBitmap, val diameter: Dp, val inset: Dp)

/**
 * The decoration of a member ([userId]) for an avatar box of [sizeDp], once its image is in hand; null for none, an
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
    val loaded = read?.takeIf { it.first == Triple(id, big, version) }?.second
    if (id == null || loaded == null) return null
    return AvatarDecoration(loaded, decorationDiameter(sizeDp.toFloat(), id).dp, statusDotInset(sizeDp.toFloat()).dp)
}

private val EMPTY_BOOK = kotlinx.coroutines.flow.MutableStateFlow(DecorationBook.EMPTY)

/** The photo, shrunk to its share of the box, when a decoration is drawn around it. */
fun Modifier.decoratedPhoto(decoration: AvatarDecoration?): Modifier =
    if (decoration == null) this else graphicsLayer(scaleX = DECORATION_PHOTO_SHARE, scaleY = DECORATION_PHOTO_SHARE)

/**
 * The frame: centred on the box, larger than it, taking no room and catching no touch (an image has no pointer input),
 * unknown to TalkBack. Put it after the photo and before the status dot.
 */
@Composable
fun BoxScope.DecorationFrame(decoration: AvatarDecoration?) {
    if (decoration == null) return
    Image(
        decoration.image,
        contentDescription = null,
        modifier = Modifier.align(Alignment.Center).requiredSize(decoration.diameter),
        contentScale = ContentScale.Fit,
    )
}
