package io.selfhostr.plimail.feature.mailread

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import io.selfhostr.plimail.core.designsystem.LocalAssistantAvailable
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.feature.assistant.MailAction
import io.selfhostr.plimail.feature.assistant.MailAssistantPage
import io.selfhostr.plimail.feature.assistant.MailAssistantState
import io.selfhostr.plimail.feature.maillist.data.FaviconSource
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import io.selfhostr.plimail.feature.maillist.data.PromoAccount
import io.selfhostr.plimail.feature.maillist.data.Promotions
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
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ReadScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val clock = Clock.fixed(Instant.parse("2026-12-03T15:00:00Z"), ZoneId.of("Europe/Zurich"))

    private val message = ReaderMessage(
        id = MESSAGE, accountId = ACCOUNT, accountEmail = "moi@exemple.ch", folder = "INBOX",
        subject = "Réunion de jeudi", fromName = "Camille Rochat", fromEmail = "camille.rochat@exemple.ch",
        to = listOf(Address("", "moi@exemple.ch")), cc = listOf(Address("Luc Favre", "luc.favre@exemple.ch")), replyTo = emptyList(),
        date = Instant.parse("2026-12-03T09:42:00Z"), snippet = "Bonjour, je vous propose de décaler la réunion", isRead = true, isStarred = false,
        accountName = "Travail",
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
        messageId = MESSAGE, loading = false, thread = listOf(message),
        bodies = mapOf(MESSAGE to BodyState.Ready(body)),
        downloads = mapOf(AttachmentKey(MESSAGE, "3") to DownloadState.Running(0.4f)),
    )

    private fun shot(name: String, state: ReadUiState) = shot(name) { ReadScreen(state, object : ReadActions {}) }

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent {
            CompositionLocalProvider(LocalReadClock provides clock, LocalAssistantAvailable provides true) {
                PlimailTheme(dark = dark) { content() }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/read_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/read_${name}_dark.png")
    }

    private val filed = loaded.copy(
        thread = listOf(message.copy(folder = "Promotions")),
        promotions = Promotions(listOf(PromoAccount(ACCOUNT, "on", available = true, folder = "Promotions"))),
    )

    @Test
    fun `a filed promotion says why, with the way out`() = shot("promotion", filed)

    @Test
    fun `taken out of the promotions, with undo`() =
        shot("promotion_back", filed.copy(correction = PromoCorrection(MESSAGE, MESSAGE, moved = true)))

    @Test
    fun message() = shot("message", loaded)

    /** Fake pages for the PDF preview: a white sheet with a title bar and grey lines, as a document looks. */
    private val samplePages = object : PdfPages {
        override val count = 2
        override fun ratio(index: Int) = 210f / 297f
        override suspend fun render(index: Int, widthPx: Int): ImageBitmap {
            val h = (widthPx / ratio(index)).toInt()
            return Bitmap.createBitmap(widthPx, h, Bitmap.Config.ARGB_8888).apply {
                eraseColor(0xFFFFFFFF.toInt())
                val c = Canvas(this)
                val ink = Paint().apply { color = 0xFF2B2F36.toInt() }
                val grey = Paint().apply { color = 0xFFC9CDD3.toInt() }
                val m = widthPx * 0.1f
                c.drawRect(m, m, widthPx * 0.6f, m + widthPx * 0.05f, ink)
                var y = m + widthPx * 0.12f
                while (y < h - m) {
                    c.drawRect(m, y, widthPx - m, y + widthPx * 0.02f, grey)
                    y += widthPx * 0.05f
                }
            }.asImageBitmap()
        }
    }

    @Test
    fun pdfPreview() = shot("pdf_preview") { FilePreviewScreen("Plan-salle-2.pdf", {}, {}, {}) { PdfPreview(PdfState.Ready(samplePages)) } }

    /** A PDF the platform cannot draw (damaged or protected): why, the buttons still there. */
    @Test
    fun pdfPreviewFailed() = shot("pdf_preview_failed") { FilePreviewScreen("Contrat-signé.pdf", {}, {}, {}) { PdfPreview(PdfState.Failed) } }

    /** A picture as white as the light theme: the cross does not depend on it. */
    @Test
    fun picturePreview() = shot("picture_preview") {
        val white = Bitmap.createBitmap(600, 1300, Bitmap.Config.ARGB_8888).apply { eraseColor(0xFFFFFFFF.toInt()) }
        FilePreviewScreen("IMG_20261229_photo-de-la-salle-de-reunion.jpg", {}, {}, {}) { PicturePreview(PictureState.Ready(white.asImageBitmap())) }
    }

    @Test
    fun everyStateOfThePreviewHasItsWayOut() {
        var closed = 0
        var document by mutableStateOf<@Composable () -> Unit>({ PdfPreview(PdfState.Loading) })
        compose.setContent { PlimailTheme { FilePreviewScreen("a.pdf", {}, {}, { closed++ }) { document() } } }
        val states = listOf<@Composable () -> Unit>(
            { PdfPreview(PdfState.Failed) }, { PdfPreview(PdfState.Ready(samplePages)) },
            { PicturePreview(PictureState.Failed) }, { PicturePreview(PictureState.Loading) },
        )
        for (state in states) {
            document = state
            compose.mainClock.advanceTimeByFrame()
            compose.onNodeWithTag("previewClose").performClick()
            compose.onNodeWithTag("previewShare").assertExists()
        }
        assertEquals(states.size, closed)
    }

    private fun attachments(n: Int) = listOf(
        Attachment("2", "Offre-renovation-salle-de-reunion-2026.pdf", "application/pdf", 340_000),
        Attachment("3", "plan.png", "image/png", 1_200_000),
        Attachment("4", "Conditions-generales.docx", "application/msword", 48_000),
    ).take(n)

    @Composable
    private fun Grid(n: Int) = Box(Modifier.padding(16.dp)) {
        AttachmentGrid(attachments(n)) { a, m -> AttachmentCard(a, null, null, m.testTag("card-${a.part}")) {} }
    }

    @Test
    fun attachmentsGoTwoByTwo() {
        shot("attachments") { Grid(3) }
        val first = compose.onNodeWithTag("card-2").getBoundsInRoot()
        val second = compose.onNodeWithTag("card-3").getBoundsInRoot()
        val third = compose.onNodeWithTag("card-4").getBoundsInRoot()
        assertEquals(first.top, second.top)
        assertEquals((first.right - first.left).value, (second.right - second.left).value, 0.5f)
        assertEquals((first.right - first.left).value, (third.right - third.left).value, 0.5f)
        assertTrue(third.top >= first.bottom)
    }

    @Test
    fun oneAttachmentTakesTheWidthAndAVeryLargeTextOnePerLine() {
        var n by mutableStateOf(1)
        compose.setContent { PlimailTheme { AtFontScale { Grid(n) } } }
        n = 2
        compose.waitForIdle()
        val first = compose.onNodeWithTag("card-2").getBoundsInRoot()
        val second = compose.onNodeWithTag("card-3").getBoundsInRoot()
        assertTrue(second.top >= first.bottom)
        assertEquals(first.left, second.left)
    }

    /** A file no app opens: the reader says so and offers to save it (the dialog is its own window). */
    @OptIn(ExperimentalRoborazziApi::class)
    @Test
    fun noAppDialog() {
        var dark by mutableStateOf(false)
        compose.setContent {
            CompositionLocalProvider(LocalReadClock provides clock, LocalAssistantAvailable provides true) {
                PlimailTheme(dark = dark) {
                    ReadScreen(loaded, object : ReadActions {})
                    NoAppDialog("Plan-salle-2.dwg", {}, {})
                }
            }
        }
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/read_no_app_light.png")
        dark = true
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/read_no_app_dark.png")
    }

    /** The sender's domain has an icon: it fills the round avatar of the top line, as in the list. */
    @Test
    fun favicon() = shot("favicon") {
        val icon = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888).apply {
            eraseColor(0xFF1565C0.toInt())
            Canvas(this).drawCircle(32f, 32f, 14f, Paint().apply { color = 0xFFFFFFFF.toInt(); isAntiAlias = true })
        }.asImageBitmap()
        val favicons = object : FaviconSource {
            override fun cached(domain: String): ImageBitmap? = icon.takeIf { domain == "exemple.ch" }
            override suspend fun image(domain: String): ImageBitmap? = cached(domain)
            override suspend fun waitMs(domain: String): Long? = null
        }
        ReadScreen(loaded, object : ReadActions {}, favicons = favicons)
    }

    /** The assistant's sheet as the reader opens it: the actions, then a written reply with its buttons. */
    @Test
    fun assistantMenu() = shot("assistant_menu") { MailAssistantPage(MailAssistantState(), {}, {}, {}, {}, {}, {}, {}, {}) }

    @Test
    fun assistantAnswer() = shot("assistant_answer") {
        MailAssistantPage(
            MailAssistantState(
                action = MailAction.Reply, done = true,
                text = "Bonjour Camille,\n\nJeudi 14 h en salle 2 me convient très bien. Je prendrai le plan avec moi.\n\nBonne journée,\nNoé",
            ),
            {}, {}, {}, {}, {}, {}, {}, {},
        )
    }

    /** A streamed answer while it comes: the text so far, the small spinner under it, no buttons yet. */
    @Test
    fun assistantStreaming() = shot("assistant_streaming") {
        MailAssistantPage(
            MailAssistantState(action = MailAction.Summarize, running = true, text = "Camille propose de décaler la réunion de jeudi à 14 h"),
            {}, {}, {}, {}, {}, {}, {}, {},
        )
    }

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
                thread = listOf(message, earlier, older),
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
