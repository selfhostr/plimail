package io.selfhostr.plimail.feature.chat

import android.app.Application
import android.graphics.drawable.Drawable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.designsystem.DecorationBook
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
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The picker: a tap on a cell plays its animation once; opening it, or a taken cell, plays nothing. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class DecorationPickerTapTest {
    @get:Rule
    val compose = createComposeRule()

    private class Directory : DecorationSource {
        val asked = mutableListOf<String>()
        override val book: StateFlow<DecorationBook> = MutableStateFlow(DecorationBook.EMPTY)

        override suspend fun image(id: String, big: Boolean, version: String): ImageBitmap = ImageBitmap(8, 8)
        override fun hasAnimation(id: String) = true
        override suspend fun animation(id: String, big: Boolean, version: String, px: Int): Drawable? = null.also { asked += "$id/$big" }
        override suspend fun refresh(force: Boolean) = Unit
        override fun reset() = Unit
    }

    private val worn = mutableListOf<String?>()

    private fun open(directory: Directory) {
        val state = MyProfileState(
            loaded = true, chatOn = true, mine = MyChat(userId = "u1", decoration = "or"),
            decorations = DecorationsUi("v1", listOf("or", "argent", "cyber"), taken = setOf("cyber")),
        )
        val actions = object : ProfileActions {
            override fun wearDecoration(id: String?) { worn += id }
        }
        compose.setContent {
            CompositionLocalProvider(LocalDecorationHost provides directory) {
                PlimailTheme { MessagerieDecorations { DecorationPickerDialog(state, state.decorations!!, actions, onClose = {}) } }
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun `a tap on a free cell wears it and plays its animation once`() {
        val directory = Directory()
        open(directory)
        assertTrue("opening the picker plays nothing", directory.asked.isEmpty())
        compose.onNodeWithTag("decoration-argent").performClick()
        compose.waitForIdle()
        assertEquals(listOf("argent"), worn)
        assertEquals(listOf("argent/true"), directory.asked)
    }

    @Test
    fun `a tap on the worn cell plays it again, a taken cell plays nothing`() {
        val directory = Directory()
        open(directory)
        compose.onNodeWithTag("decoration-or").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("decoration-cyber").performClick()
        compose.waitForIdle()
        assertEquals(listOf("or/true"), directory.asked)
        assertEquals(listOf<String?>("or"), worn)
    }
}
