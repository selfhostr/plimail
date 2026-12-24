package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.input.TextFieldValue
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The composer with the system font at its largest: every control is named, big enough and not cut off. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class ComposeA11yTest {
    @get:Rule
    val compose = createComposeRule()

    private val noe = Identity("a1", null, "Noé", "noe@exemple.ch", "<p>Noé</p>")
    private val reply = ComposeUiState(
        mode = ComposeMode.Reply,
        loading = false,
        identities = listOf(noe),
        from = noe,
        to = listOf(Recipient("camille@exemple.ch", "Camille Rochat")),
        subject = "Re: Réunion de jeudi",
        body = TextFieldValue("Bonjour Camille,"),
        quote = Quote("\n\nLe 1 décembre, Camille a écrit :\n> On se voit jeudi ?", ""),
    )

    private fun check(state: ComposeUiState) {
        compose.setContent { PlimailTheme { AtFontScale { ComposeScreen(state, object : ComposeActions {}) } } }
        compose.assertAccessible()
    }

    @Test
    fun reply() = check(reply)

    @Test
    fun withFiles() = check(
        reply.copy(
            showCcBcc = true,
            attachments = listOf(
                ComposeAttachment.Upload("u1", "plan.pdf", 1_468_006, progress = 1f, serverId = "s1"),
                ComposeAttachment.Forwarded("f1", ForwardedFile("m", "2", "ordre-du-jour.pdf", 98_304)),
            ),
        ),
    )

    @Test
    fun replyElsewhere() {
        check(reply.copy(to = listOf(Recipient("autre@ailleurs.example", "Camille Rochat")), replyElsewhere = listOf("autre@ailleurs.example")))
        compose.onNodeWithText("Répondre à : autre@ailleurs.example").assertIsDisplayed()
    }
}
