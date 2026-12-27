package io.selfhostr.plimail.feature.chat

import android.app.Application
import android.content.Context
import android.graphics.drawable.Drawable
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.designsystem.DecorationBook
import io.selfhostr.plimail.core.designsystem.DecorationEntry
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

/** When a decoration may move: a person's card only, and not when the phone's animations are off or in battery saver. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class AnimatedDecorationTest {
    @get:Rule
    val compose = createComposeRule()

    private val context = ApplicationProvider.getApplicationContext<Application>()

    /** Has the animation of `or` only, and never has a file to give: the still ring is all there is. */
    private class Directory(private val animated: Set<String> = setOf("or")) : DecorationSource {
        val asked = mutableListOf<String>()
        override val book: StateFlow<DecorationBook> = MutableStateFlow(DecorationBook.of("v1", listOf(DecorationEntry("u1", "or"), DecorationEntry("u2", "argent"))))

        override suspend fun image(id: String, big: Boolean, version: String): ImageBitmap = ImageBitmap(8, 8)
        override fun hasAnimation(id: String) = id in animated
        override suspend fun animation(id: String, big: Boolean, version: String, px: Int): Drawable? = null.also { asked += "$id/$big/$version" }
        override suspend fun refresh(force: Boolean) = Unit
        override fun reset() = Unit
    }

    private fun show(directory: Directory, userId: String, play: Boolean, size: Int = 48) {
        compose.setContent {
            CompositionLocalProvider(LocalDecorationHost provides directory) {
                PlimailTheme { MessagerieDecorations { ChatAvatar("L", size = size, userId = userId, playDecoration = play) } }
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun `a person's card asks for the animation once`() {
        val directory = Directory()
        show(directory, "u1", play = true)
        assertEquals(listOf("or/true/v1"), directory.asked)
    }

    @Test
    fun `a list, a conversation or a call asks for none`() {
        val directory = Directory()
        show(directory, "u1", play = false)
        assertTrue(directory.asked.isEmpty())
    }

    @Test
    fun `a badge without animation behaves as today`() {
        val directory = Directory()
        show(directory, "u2", play = true)
        assertTrue(directory.asked.isEmpty())
    }

    @Test
    fun `nothing is read when the phone's animations are off`() {
        Settings.Global.putFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 0f)
        val directory = Directory()
        show(directory, "u1", play = true)
        assertTrue(directory.asked.isEmpty())
    }

    @Test
    fun `nothing is read in battery saver`() {
        shadowOf(context.getSystemService(Context.POWER_SERVICE) as PowerManager).setIsPowerSaveMode(true)
        val directory = Directory()
        show(directory, "u1", play = true)
        assertTrue(directory.asked.isEmpty())
    }

    // xxhdpi is 3 px per dp: an avatar of 48 dp has a ring of 88 dp (264 px), one of 24 dp a ring of 44 dp (131 px).
    @Test
    fun `a small ring asks for the small file`() {
        val directory = Directory()
        show(directory, "u1", play = true, size = 24)
        assertEquals(listOf("or/false/v1"), directory.asked)
    }

    @Test
    fun `a ring larger than the largest file is not animated, never blown up`() {
        val directory = Directory()
        // 140 dp: a ring of 256 dp, 768 px, over the 400 px of the file.
        show(directory, "u1", play = true, size = 140)
        assertTrue(directory.asked.isEmpty())
    }
}
