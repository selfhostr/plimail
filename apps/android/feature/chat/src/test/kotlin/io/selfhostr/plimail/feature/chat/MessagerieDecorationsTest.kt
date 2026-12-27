package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.test.junit4.createComposeRule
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
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The decoration shows in the Messagerie's screens (they are wrapped in `MessagerieDecorations`) and nowhere else. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class MessagerieDecorationsTest {
    @get:Rule
    val compose = createComposeRule()

    private class Directory : DecorationSource {
        var images = 0
        override val book: StateFlow<DecorationBook> = MutableStateFlow(DecorationBook.of("v1", listOf(DecorationEntry("u1", "or"))))

        override suspend fun image(id: String, big: Boolean, version: String): ImageBitmap? = null.also { images++ }
        override suspend fun refresh(force: Boolean) = Unit
        override fun reset() = Unit
    }

    @Test
    fun `a member's avatar in the Messagerie asks for their decoration`() {
        val directory = Directory()
        compose.setContent {
            CompositionLocalProvider(LocalDecorationHost provides directory) {
                PlimailTheme { MessagerieDecorations { ChatAvatar("L", size = 44, userId = "u1") } }
            }
        }
        compose.waitForIdle()
        assertTrue(directory.images > 0)
    }

    @Test
    fun `the same avatar outside the Messagerie asks for none`() {
        val directory = Directory()
        compose.setContent {
            CompositionLocalProvider(LocalDecorationHost provides directory) { PlimailTheme { ChatAvatar("L", size = 44, userId = "u1") } }
        }
        compose.waitForIdle()
        assertEquals(0, directory.images)
    }
}
