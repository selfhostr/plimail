package io.selfhostr.plimail.feature.compose

import org.junit.Assert.assertTrue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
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
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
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
    fun threeAnswers() {
        // The system's own setting: a dialog is a window, which does not follow [AtFontScale].
        org.robolectric.RuntimeEnvironment.setFontScale(2f)
        try {
            for (dialog in listOf(ComposeDialog.ScheduleExists, ComposeDialog.Discard)) dialogs(dialog)
        } finally {
            org.robolectric.RuntimeEnvironment.setFontScale(1f)
        }
    }

    private var dialog by mutableStateOf<ComposeDialog?>(null)
    private var set = false

    /** Every answer whole and inside the screen, one under the other (their touch areas may meet, not their words). */
    private fun dialogs(asked: ComposeDialog) {
        dialog = asked
        if (!set) compose.setContent { PlimailTheme { ComposeScreen(reply.copy(dialog = dialog), object : ComposeActions {}) } }
        set = true
        compose.waitForIdle()
        val answers = if (asked == ComposeDialog.Discard) listOf("Enregistrer le brouillon", "Supprimer le brouillon", "Continuer la rédaction")
        else listOf("Voir les envois", "Programmer aussi celle-ci", "Revenir au message")
        val places = answers.map { compose.onNodeWithText(it).assertIsDisplayed().getUnclippedBoundsInRoot() }.sortedBy { it.top }
        places.zipWithNext { a, b -> assertTrue("$asked: $a over $b", b.top >= a.bottom - 9.dp) }
        assertTrue("$asked: $places", places.all { it.right - it.left > 120.dp && it.right <= 390.dp })
    }

    @Test
    fun replyElsewhere() {
        check(reply.copy(to = listOf(Recipient("autre@ailleurs.example", "Camille Rochat")), replyElsewhere = listOf("autre@ailleurs.example")))
        compose.onNodeWithText("Répondre à : autre@ailleurs.example").assertIsDisplayed()
    }
}
