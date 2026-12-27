package io.selfhostr.plimail.feature.mailread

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
import java.time.Instant

/** The decoration shows in the Messagerie only: the reader's avatars (the mail and its conversation) ask for none. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class NoMailDecorationTest {
    @get:Rule
    val compose = createComposeRule()

    private class Directory : DecorationSource {
        var images = 0
        override val book: StateFlow<DecorationBook> = MutableStateFlow(
            DecorationBook.of("v1", listOf(MESSAGE, EARLIER, "camille.rochat@exemple.ch").map { DecorationEntry(it, "or") }),
        )

        override suspend fun image(id: String, big: Boolean, version: String): ImageBitmap? = null.also { images++ }
        override suspend fun refresh(force: Boolean) = Unit
        override fun reset() = Unit
    }

    private fun message(id: String) = ReaderMessage(
        id = id, accountId = ACCOUNT, accountEmail = "moi@exemple.ch", folder = "INBOX",
        subject = "Réunion de jeudi", fromName = "Camille Rochat", fromEmail = "camille.rochat@exemple.ch",
        to = listOf(Address("", "moi@exemple.ch")), cc = emptyList(), replyTo = emptyList(),
        date = Instant.parse("2026-12-03T09:42:00Z"), snippet = "Bonjour", isRead = true, isStarred = false,
        senderVerified = true,
    )

    @Test
    fun `a verified sender, alone or in a conversation, wears no decoration`() {
        val directory = Directory()
        val thread = listOf(message(MESSAGE), message(EARLIER))
        compose.setContent {
            CompositionLocalProvider(LocalDecorationHost provides directory, LocalDecorations provides directory) {
                PlimailTheme { ReadScreen(ReadUiState(messageId = MESSAGE, loading = false, thread = thread), object : ReadActions {}) }
            }
        }
        compose.waitForIdle()
        assertEquals(0, directory.images)
    }
}
