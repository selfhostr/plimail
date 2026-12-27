package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.test.junit4.createComposeRule
import io.selfhostr.plimail.core.designsystem.DecorationBook
import io.selfhostr.plimail.core.designsystem.DecorationEntry
import io.selfhostr.plimail.core.designsystem.DecorationSource
import io.selfhostr.plimail.core.designsystem.LocalDecorationHost
import io.selfhostr.plimail.core.designsystem.LocalDecorations
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The decoration shows in the Messagerie only: a mail's avatar never asks for one, whatever the directory holds. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class NoMailDecorationTest {
    @get:Rule
    val compose = createComposeRule()

    /** A directory where everyone, by id, wears one; it counts the images asked for. */
    private class Directory : DecorationSource {
        var images = 0
        override val book: StateFlow<DecorationBook> =
            MutableStateFlow(DecorationBook.of("v1", listOf("u1", "c@exemple.ch", "camille.rochat@exemple.ch").map { DecorationEntry(it, "or") }))

        override suspend fun image(id: String, big: Boolean, version: String): ImageBitmap? = null.also { images++ }
        override suspend fun refresh(force: Boolean) = Unit
        override fun reset() = Unit
    }

    @Test
    fun `the list's avatars ask for no decoration, with the directory full and the sender verified`() {
        val directory = Directory()
        val rows = listOf(
            MessageItem("1", null, "Camille Rochat", "Réunion", "Bonjour…", ListTime.Clock("10:42"), true, true, false, true, 1, 0xFF7DA9FF),
        )
        compose.setContent {
            // Even if a host provided it for the whole app, a mail's avatar does not read it.
            CompositionLocalProvider(LocalDecorationHost provides directory, LocalDecorations provides directory) {
                PlimailTheme {
                    InboxScreen(InboxUiState(accounts = emptyList(), rows = rows, endReached = true), object : InboxActions {})
                }
            }
        }
        compose.waitForIdle()
        assertEquals(0, directory.images)
    }
}
