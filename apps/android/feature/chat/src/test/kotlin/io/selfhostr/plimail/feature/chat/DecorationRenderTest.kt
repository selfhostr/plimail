package io.selfhostr.plimail.feature.chat

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.Drawable
import android.os.Looper
import android.view.View
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.AvatarDecoration
import io.selfhostr.plimail.core.designsystem.DecorationBook
import io.selfhostr.plimail.core.designsystem.DecorationFrame
import io.selfhostr.plimail.core.designsystem.DecorationSource
import io.selfhostr.plimail.core.designsystem.LocalDecorationHost
import io.selfhostr.plimail.core.designsystem.MessagerieDecorations
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Duration

/**
 * What is drawn while a decoration moves, rendered by the real compositor with a WebP made here (the product's files are
 * never in the repo): the still ring is blue on the left half; the animation begins and ends on it, and its middle image is
 * red on the RIGHT half. So at any moment exactly one of them is seen: nothing is drawn beside the other, and nothing is
 * missing (a blink) at the start or at the end.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class DecorationRenderTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun half(color: Int, left: Boolean): Bitmap = Bitmap.createBitmap(40, 40, Bitmap.Config.ARGB_8888).apply {
        for (x in 0 until 40) for (y in 0 until 40) if ((x < 20) == left) setPixel(x, y, color)
    }

    /** The `VP8L` chunk of [bitmap] as a file has it (tag, size, data, padding), found among the chunks of the file. */
    private fun lossless(bitmap: Bitmap): ByteArray {
        val out = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.WEBP_LOSSLESS, 100, it) }.toByteArray()
        var at = 12
        while (at + 8 <= out.size) {
            val size = (out[at + 4].toInt() and 0xFF) or ((out[at + 5].toInt() and 0xFF) shl 8) or ((out[at + 6].toInt() and 0xFF) shl 16)
            val end = at + 8 + size + size % 2
            if (String(out, at, 4) == "VP8L") return out.copyOfRange(at, minOf(end, out.size))
            at = end
        }
        error("no VP8L chunk in the encoded file")
    }

    private fun le(v: Int, n: Int) = ByteArray(n) { (v shr (8 * it)).toByte() }

    private fun chunk(tag: String, body: ByteArray) = tag.toByteArray() + le(body.size, 4) + body + ByteArray(body.size % 2)

    /** Three images of the canvas, each replacing the one before (no blending): still, [middle] for [middleMs], still. */
    private fun webp(still: Bitmap, middle: Bitmap, middleMs: Int): ByteArray {
        fun frame(bitmap: Bitmap, ms: Int) = chunk("ANMF", le(0, 3) + le(0, 3) + le(39, 3) + le(39, 3) + le(ms, 3) + byteArrayOf(0x02) + lossless(bitmap))
        val body = "WEBP".toByteArray() + chunk("VP8X", byteArrayOf(0x12, 0, 0, 0) + le(39, 3) + le(39, 3)) +
            chunk("ANIM", ByteArray(6)) + frame(still, 100) + frame(middle, middleMs) + frame(still, 100)
        return "RIFF".toByteArray() + le(body.size, 4) + body
    }

    private val blue = Color.rgb(0, 0, 255)
    private val red = Color.rgb(255, 0, 0)

    private class Source(val file: ByteArray) : DecorationSource {
        var drawable: Drawable? = null
        override val book: StateFlow<DecorationBook> = MutableStateFlow(DecorationBook.EMPTY)
        override suspend fun image(id: String, big: Boolean, version: String): ImageBitmap? = null
        override fun hasAnimation(id: String) = true
        override suspend fun animation(id: String, big: Boolean, version: String, px: Int): Drawable? =
            ChatMediaLoader.decodeDecoration(file, px).also { drawable = it }
        override suspend fun refresh(force: Boolean) = Unit
        override fun reset() = Unit
    }

    private enum class Seen { Still, Moving, Both, Nothing }

    /** The window drawn as it is now, by the view system (the compose rule's own capture waits for an idle that a playing animation never gives). */
    private fun screen(): Bitmap {
        val view = compose.activity.window.decorView
        view.measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 400, 400)
        return Bitmap.createBitmap(400, 400, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
    }

    /** What the screen shows now: blue anywhere is the still ring (its left half), red anywhere is the moving image (its right half). */
    private fun seen(shot: Bitmap): Seen {
        val pixels = IntArray(shot.width * shot.height).also { shot.getPixels(it, 0, shot.width, 0, 0, shot.width, shot.height) }
        val blueSeen = pixels.count { Color.blue(it) > 200 && Color.red(it) < 50 && Color.green(it) < 50 && Color.alpha(it) > 200 } > 200
        val redSeen = pixels.count { Color.red(it) > 200 && Color.blue(it) < 50 && Color.green(it) < 50 && Color.alpha(it) > 200 } > 200
        return when {
            blueSeen && redSeen -> Seen.Both
            blueSeen -> Seen.Still
            redSeen -> Seen.Moving
            else -> Seen.Nothing
        }
    }

    @Test
    fun `the still ring, then only the moving image, then the still ring again, never both and never nothing`() {
        val stillBitmap = half(blue, left = true)
        val source = Source(webp(stillBitmap, half(red, left = false), middleMs = 2500))
        val decoration = AvatarDecoration(stillBitmap.asImageBitmap(), 80.dp, 0.dp, "or", true, "v1")
        compose.setContent {
            CompositionLocalProvider(LocalDecorationHost provides source) {
                PlimailTheme { MessagerieDecorations { Box(Modifier.size(80.dp)) { DecorationFrame(decoration, playOnOpen = true) } } }
            }
        }
        val seenInOrder = mutableListOf<Seen>()
        val shots = mutableSetOf<Pair<Seen, Int>>()
        val start = System.currentTimeMillis()
        while (System.currentTimeMillis() - start < 9_000) {
            compose.mainClock.advanceTimeByFrame()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(40))
            Thread.sleep(40)
            val shot = screen()
            val now = seen(shot)
            if (seenInOrder.lastOrNull() != now) seenInOrder += now
            // One picture of each moment for a human to look at: before, in the middle, after.
            if (now != Seen.Nothing && seenInOrder.size <= 3 && shots.add(now to seenInOrder.size)) {
                File("build/outputs/roborazzi").apply { mkdirs() }.resolve("decoration_anim_${seenInOrder.size}_$now.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
            }
            if (seenInOrder.size >= 3 && now == Seen.Still && seenInOrder.contains(Seen.Moving)) break
        }
        assertEquals("what was on screen, in order: $seenInOrder", listOf(Seen.Still, Seen.Moving, Seen.Still), seenInOrder)
        assertTrue("the animation is let go at the end", source.drawable?.let { (it as android.graphics.drawable.AnimatedImageDrawable).isRunning } == false)
    }
}
