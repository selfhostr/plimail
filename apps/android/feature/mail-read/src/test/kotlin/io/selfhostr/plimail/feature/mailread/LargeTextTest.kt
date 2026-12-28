package io.selfhostr.plimail.feature.mailread

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.height
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.builtins.serializer
import io.selfhostr.plimail.api.models.CalendarGetMessageInvitation200ResponseInvitation as Invitation
import io.selfhostr.plimail.core.designsystem.LocalAssistantAvailable
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.network.PlimailHttp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Clock
import java.time.Instant
import java.time.ZoneId

/** The reader's top bar and the invitation card at 1.0, 1.5 and 2.0 of the system's text size, on a small screen. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w320dp-h568dp-xxhdpi")
class LargeTextTest {
    @get:Rule
    val compose = createComposeRule()

    private val clock = Clock.fixed(Instant.parse("2026-12-03T15:00:00Z"), ZoneId.of("Europe/Zurich"))
    private val scales = listOf(1f, 1.5f, 2f)

    private fun invitation(summary: String, method: String = "REQUEST") = PlimailHttp.json.decodeFromString<Invitation>(
        """{"key":"k","uid":"u","recurrenceId":null,"sequence":1,"source":"mail","status":"NEEDS-ACTION","answeredAt":null,
        "summary":${PlimailHttp.json.encodeToString(String.serializer(), summary)},"location":"Salle 2","description":null,"allDay":false,
        "start":"2026-12-10T09:00:00Z","end":"2026-12-10T10:00:00Z","timezone":null,"isRecurring":false,
        "organizer":{"name":"Camille Rochat","email":"camille@exemple.ch"},"invitedAs":"moi@exemple.ch","messageId":"m","messageIds":["m"],
        "accountId":"a","accountEmail":"moi@exemple.ch","accountName":"Travail","eventId":null,"calendarId":"c","readOnly":false,
        "verified":true,"conflicts":[],"method":"$method","updated":false,"previousStart":null,"replier":null}""",
    )

    private val longTitle = "Atelier de préparation de la réunion trimestrielle du comité de pilotage avec toutes les équipes " +
        "concernées par le projet de migration, y compris les partenaires externes et les représentants des sites régionaux"

    private var scale by mutableStateOf(1f)

    /** Shown once; [at] then changes the text size (a fresh composition each time). */
    private fun show(content: @Composable () -> Unit) = compose.setContent {
        CompositionLocalProvider(
            LocalReadClock provides clock, LocalAssistantAvailable provides true,
            LocalDensity provides Density(LocalDensity.current.density, scale),
        ) { PlimailTheme { key(scale) { content() } } }
    }

    private fun at(size: Float) {
        scale = size
        compose.waitForIdle()
    }

    private val message = ReaderMessage(
        id = MESSAGE, accountId = ACCOUNT, accountEmail = "moi@exemple.ch", folder = "INBOX",
        subject = "Réunion de jeudi", fromName = "Camille Rochat", fromEmail = "camille.rochat@exemple.ch",
        to = listOf(Address("", "moi@exemple.ch")), cc = emptyList(), replyTo = emptyList(),
        date = Instant.parse("2026-12-03T09:42:00Z"), snippet = "Bonjour", isRead = true, isStarred = false, accountName = "Travail",
    )

    @Test
    fun `a very long title stops at three lines, shows whole on a tap, and the buttons stay in reach`() {
        show { InvitationCardContent(invitation(longTitle), busy = false, failed = false, onAnswer = {}) }
        for (size in scales) {
            at(size)
            compose.onNodeWithText("Accepter").assertIsDisplayed()
            val small = compose.onNodeWithTag("invitationTitle").getUnclippedBoundsInRoot()
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/invitation_long_$size.png")
            compose.onNodeWithTag("invitationTitle").performClick()
            val whole = compose.onNodeWithTag("invitationTitle").getUnclippedBoundsInRoot()
            assertTrue("at $size the title grows when tapped", whole.height > small.height)
        }
    }

    @Test
    fun `a cancelled invitation says so and takes the buttons away`() {
        show { InvitationCardContent(invitation("Réunion de jeudi"), busy = false, failed = false, onAnswer = {}, gone = true) }
        for (size in scales) {
            at(size)
            compose.onNodeWithTag("invitationGone").assertIsDisplayed()
            compose.onNodeWithText("Cette invitation n'est plus ouverte : elle a été annulée ou remplacée.").assertIsDisplayed()
            assertEquals(0, compose.onAllNodesWithTextCount("Accepter"))
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/invitation_gone_$size.png")
        }
    }

    @Test
    fun `the top bar keeps both lines whole`() {
        show { ReadScreen(ReadUiState(messageId = MESSAGE, loading = false, thread = listOf(message)), object : ReadActions {}) }
        for (size in scales) {
            at(size)
            compose.onNodeWithText("À Travail", substring = true).assertIsDisplayed()
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/read_bar_$size.png")
        }
    }

    private fun androidx.compose.ui.test.junit4.ComposeContentTestRule.onAllNodesWithTextCount(text: String) =
        onAllNodesWithText(text).fetchSemanticsNodes().size
}
