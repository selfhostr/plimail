package io.selfhostr.plimail.feature.mailread

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Clock
import java.time.Instant
import java.time.ZoneId

/**
 * JVM screenshots of the reader, light and dark. Robolectric draws no WebView: the body is its text
 * ([PlainBodyRenderer]).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class ReadScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val clock = Clock.fixed(Instant.parse("2026-12-03T15:00:00Z"), ZoneId.of("Europe/Zurich"))

    private val message = ReaderMessage(
        id = MESSAGE, accountId = ACCOUNT, accountEmail = "moi@exemple.ch", folder = "INBOX",
        subject = "Réunion de jeudi", fromName = "Camille Rochat", fromEmail = "camille.rochat@exemple.ch",
        to = listOf(Address("", "moi@exemple.ch")), cc = listOf(Address("Luc Favre", "luc.favre@exemple.ch")), replyTo = emptyList(),
        date = Instant.parse("2026-12-03T09:42:00Z"), snippet = "Bonjour, je vous propose de décaler la réunion", isRead = true, isStarred = false,
    )
    private val body = ReaderBody(
        html = "<p>…</p>",
        text = "Bonjour,\n\nJe vous propose de décaler la réunion de jeudi à 14 h, salle 2. Le plan est en pièce jointe.\n\nBonne journée,\nCamille",
        darkCss = null, lightOnly = false,
        attachments = listOf(
            Attachment("2", "Plan-salle-2.pdf", "application/pdf", 188_416),
            Attachment("3", "Photo-salle.jpg", "image/jpeg", 2_400_000),
        ),
        imagesHidden = true,
    )
    private val loaded = ReadUiState(
        messageId = MESSAGE, loading = false, thread = listOf(message), expanded = setOf(MESSAGE),
        bodies = mapOf(MESSAGE to BodyState.Ready(body)),
        downloads = mapOf(AttachmentKey(MESSAGE, "3") to DownloadState.Running(0.4f)),
    )

    private fun shot(name: String, state: ReadUiState) {
        var dark by mutableStateOf(false)
        compose.setContent {
            CompositionLocalProvider(LocalReadClock provides clock) {
                PlimailTheme(dark = dark) { ReadScreen(state, object : ReadActions {}) }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/read_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/read_${name}_dark.png")
    }

    @Test
    fun message() = shot("message", loaded)

    @Test
    fun details() = shot("details", loaded.copy(detailsOpen = setOf(MESSAGE), thread = listOf(message.copy(isStarred = true))))

    @Test
    fun thread() {
        val earlier = message.copy(
            id = EARLIER, fromName = "Moi", fromEmail = "moi@exemple.ch", to = listOf(Address("Camille Rochat", "camille.rochat@exemple.ch")),
            date = Instant.parse("2026-12-02T16:10:00Z"), snippet = "Est-ce que jeudi vous convient ?",
        )
        val older = earlier.copy(id = "55555555-5555-4555-8555-555555555555", fromName = "Luc Favre", date = Instant.parse("2026-11-28T08:00:00Z"), snippet = "Je propose la salle 2.", isRead = false)
        shot(
            "thread",
            loaded.copy(
                thread = listOf(older, earlier, message),
                bodies = mapOf(MESSAGE to BodyState.Ready(body.copy(imagesHidden = false, attachments = body.attachments.take(1)))),
            ),
        )
    }

    @Test
    fun loading() = shot("loading", ReadUiState(messageId = MESSAGE))

    @Test
    fun error() = shot("error", ReadUiState(messageId = MESSAGE, loading = false, error = ReadError.Network))

    @Test
    fun link() = shot("link", loaded.copy(pendingLink = "https://exemple.ch/plan-salle-2"))
}
