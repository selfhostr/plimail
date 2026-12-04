package io.selfhostr.plimail.feature.compose

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.click
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.input.TextFieldValue
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** JVM screenshots of the composer (docs/design/mobile/Compose.dc.html), light and dark. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class ComposeScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val noe = Identity("a1", null, "Noé", "noe@exemple.ch", "<p>Noé</p>")
    private val support = Identity("a1", "al1", "Support", "support@exemple.ch", null)

    /** The mockup: a reply to Camille, the signature under the text. */
    private val reply = ComposeUiState(
        mode = ComposeMode.Reply,
        loading = false,
        identities = listOf(noe, support),
        from = noe,
        to = listOf(Recipient("camille@exemple.ch", "Camille Rochat")),
        subject = "Re: Réunion de jeudi",
        body = TextFieldValue("Bonjour Camille,\n\nC'est noté pour jeudi 14 h, salle 2. À jeudi !"),
        quote = Quote("\n\nLe 1 décembre 2026 à 14:05, Camille Rochat <camille@exemple.ch> a écrit :\n> On se voit jeudi ?", ""),
        draftStatus = DraftStatus.Saved("10:42"),
    )

    private fun shot(name: String, state: ComposeUiState) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { ComposeScreen(state, object : ComposeActions {}) } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/compose_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/compose_${name}_dark.png")
    }

    @Test
    fun reply() = shot("reply", reply)

    @Test
    fun newMessage() = shot(
        "new",
        ComposeUiState(
            loading = false,
            identities = listOf(noe),
            from = noe,
            to = listOf(Recipient("luc@exemple.ch")),
            showCcBcc = true,
            inputs = mapOf(RecipientField.Cc to "cam"),
            activeField = RecipientField.Cc,
            suggestions = listOf(
                Recipient("camille@exemple.ch", "Camille Rochat"),
                Recipient("camille.rochat@association-des-parents.exemple.org", "Camille Rochat-Vuilleumier, comité"),
                Recipient("camille.r@exemple.org"),
            ),
        ),
    )

    @Test
    fun richWithFiles() = shot(
        "rich_files",
        reply.copy(
            mode = ComposeMode.Forward,
            subject = "Fwd: Réunion de jeudi",
            to = listOf(Recipient("luc@exemple.ch"), Recipient("pas-une-adresse")),
            body = TextFieldValue("Voici **l'ordre du jour** :\n- budget\n- _planning_"),
            rich = true,
            showQuote = true,
            signatureRemoved = true,
            attachments = listOf(
                ComposeAttachment.Upload("u1", "plan.pdf", 1_468_006, progress = 0.42f),
                ComposeAttachment.Upload("u2", "photo.jpg", 98_304, progress = 1f, serverId = "s2"),
                ComposeAttachment.Forwarded("f1", ForwardedFile("m", "2", "ordre-du-jour.pdf", 98_304)),
            ),
            error = ComposeError.BadRecipient("pas-une-adresse"),
        ),
    )

    @Test
    fun `a recipient's remove cross is a 44 dp target`() {
        var removed: Recipient? = null
        compose.setContent {
            PlimailTheme {
                ComposeScreen(
                    reply,
                    object : ComposeActions {
                        override fun removeRecipient(field: RecipientField, recipient: Recipient) {
                            removed = recipient
                        }
                    },
                )
            }
        }
        val cross = compose.onNodeWithContentDescription("Retirer Camille Rochat")
        cross.assertWidthIsAtLeast(44.dp).assertHeightIsAtLeast(44.dp)
        // A tap 3 dp inside the target's top left corner: outside the 12 dp icon, the 26 dp slot and the 30 dp chip,
        // so it only lands if the whole 44 dp square really takes touches.
        cross.performTouchInput { click(Offset(3.dp.toPx(), 3.dp.toPx())) }
        org.junit.Assert.assertEquals(Recipient("camille@exemple.ch", "Camille Rochat"), removed)
        removed = null
        cross.performTouchInput { click(Offset(width - 3.dp.toPx(), height - 3.dp.toPx())) }
        org.junit.Assert.assertEquals(Recipient("camille@exemple.ch", "Camille Rochat"), removed)
    }

    @Test
    fun assistant() = shot(
        "ai",
        reply.copy(
            aiReady = true,
            ai = AiChatState(
                turns = listOf(
                    AiTurn(fromUser = true, text = "Propose une réponse polie"),
                    AiTurn(fromUser = false, text = "Bonjour Camille,\n\nC'est noté pour jeudi 14 h, salle 2. À jeudi !"),
                ),
                input = "Plus court",
            ),
        ),
    )

    @Test
    fun held() = shot("held", reply.copy(phase = SendPhase.Held("p", 8)))

    @Test
    fun noSubject() = shot("no_subject", reply.copy(subject = "", dialog = ComposeDialog.NoSubject))

    @Test
    fun loadError() = shot("load_error", ComposeUiState(mode = ComposeMode.Reply, loading = false, loadError = ComposeError.LoadFailed))
}
