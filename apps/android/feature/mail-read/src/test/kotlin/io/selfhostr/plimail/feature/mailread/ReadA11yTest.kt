package io.selfhostr.plimail.feature.mailread

import org.junit.Assert.assertThrows
import org.junit.Assert.assertEquals
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.unit.dp
import androidx.compose.ui.Modifier
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Column
import android.view.View
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Clock
import java.time.Instant
import java.time.ZoneId

/** The reader with the system font at its largest: every control is named, big enough and not cut off. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ReadA11yTest {
    @get:Rule
    val compose = createComposeRule()

    private val clock = Clock.fixed(Instant.parse("2026-12-03T15:00:00Z"), ZoneId.of("Europe/Zurich"))

    private val message = ReaderMessage(
        id = MESSAGE, accountId = ACCOUNT, accountEmail = "moi@exemple.ch", folder = "INBOX",
        subject = "Réunion de jeudi", fromName = "Camille Rochat", fromEmail = "camille.rochat@exemple.ch",
        to = listOf(Address("", "moi@exemple.ch")), cc = listOf(Address("Luc Favre", "luc.favre@exemple.ch")), replyTo = emptyList(),
        date = Instant.parse("2026-12-03T09:42:00Z"), snippet = "Bonjour", isRead = true, isStarred = false,
    )
    private val body = ReaderBody(
        html = "<p>…</p>", text = "Bonjour,\n\nJe vous propose de décaler la réunion.", darkCss = null, lightOnly = false,
        attachments = listOf(Attachment("2", "Plan-salle-2.pdf", "application/pdf", 188_416)),
        imagesHidden = true,
    )
    private val loaded = ReadUiState(
        messageId = MESSAGE, loading = false, thread = listOf(message),
        bodies = mapOf(MESSAGE to BodyState.Ready(body)),
    )

    private fun check(state: ReadUiState) {
        compose.setContent {
            CompositionLocalProvider(LocalReadClock provides clock) {
                PlimailTheme { AtFontScale { ReadScreen(state, object : ReadActions {}) } }
            }
        }
        compose.assertAccessible()
    }

    @Test
    fun message() = check(loaded)

    @Test
    fun thread() = check(loaded.copy(thread = listOf(message, message.copy(id = EARLIER, isRead = false))))

    @Test
    fun error() = check(ReadUiState(messageId = MESSAGE, loading = false, error = ReadError.Network))

    @Test
    fun replyElsewhere() {
        check(loaded.copy(thread = listOf(message.copy(replyTo = listOf(Address("camille.rochat@exemple.ch", "autre@ailleurs.example"), Address("", "Camille.Rochat@exemple.ch"))))))
        compose.onNodeWithText("Répondre à : autre@ailleurs.example").assertIsDisplayed()
    }

    /** What a view says at most: 2^24 - 1 px, which leaves no room for the margins of the reader. */
    private fun tallBody(bound: Boolean) = compose.setContent {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(24.dp)) {
            AndroidView(
                factory = { context ->
                    object : View(context) {
                        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) = setMeasuredDimension(100, 0xFFFFFF)
                    }
                },
                modifier = if (bound) Modifier.boundedHeight() else Modifier,
            )
        }
    }

    @Test
    fun aBodyTallerThanTheLayoutHoldsIsCut() {
        tallBody(bound = true)
        compose.waitForIdle()
    }

    /** Without the bound the reader would end the app: the reason for it. */
    @Test
    fun aBodyTallerThanTheLayoutHoldsThrowsAlone() {
        assertThrows(IllegalStateException::class.java) {
            tallBody(bound = false)
            compose.waitForIdle()
        }
    }

    @Test
    fun aPdfPageAlwaysHasAShape() {
        assertEquals(210f / 297f, pageRatio(0, 800), 0f)
        assertEquals(210f / 297f, pageRatio(600, 0), 0f)
        assertEquals(0.02f, pageRatio(1, 14_400), 0f)
        assertEquals(0.5f, pageRatio(300, 600), 0f)
    }
}
