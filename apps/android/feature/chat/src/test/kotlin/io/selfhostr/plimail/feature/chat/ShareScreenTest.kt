package io.selfhostr.plimail.feature.chat

import android.app.Application
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.ui.share.ShareFailure
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SkipReason
import io.selfhostr.plimail.core.ui.share.SkippedFile
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "fr-rFR-w411dp-h891dp-xhdpi")
class ShareScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val target = ShareTarget("c:1", "annonces", isTeam = true, conversationId = "1")
    private val state = ShareUiState(
        loading = false,
        files = listOf(SharedFile("f0", "plan.pdf", "application/pdf", 2048)),
        skipped = listOf(SkippedFile("secret.txt", SkipReason.Refused)),
        targets = listOf(target),
    )

    @Test
    fun `shows what is shared and needs a choice before sending`() {
        val picked = mutableListOf<ShareTarget>()
        compose.setContent { PlimailTheme { ShareScreen(state, object : ShareActions { override fun select(target: ShareTarget) { picked += target } }) } }
        compose.onNodeWithText("plan.pdf").assertIsDisplayed()
        compose.onNodeWithText("secret.txt ne peut pas être partagé.").assertIsDisplayed()
        compose.onNodeWithTag("shareMail").assertIsDisplayed()
        compose.onNodeWithTag("shareSend").assertIsNotEnabled()
        compose.onNodeWithTag("target-c:1").performClick()
        assertEquals(listOf(target), picked)
    }

    @Test
    fun `a file over the limit says so, a good choice can go`() {
        compose.setContent { PlimailTheme { ShareScreen(state.copy(selected = "c:1", maxBytes = 1024), object : ShareActions {}) } }
        compose.onNodeWithText("plan.pdf dépasse la taille maximale de la messagerie (1 Ko).").assertIsDisplayed()
        compose.onNodeWithTag("shareSend").assertIsNotEnabled()
    }

    @Test
    fun `the recipient is on the button, even when a search hides its row`() {
        var sent = 0
        compose.setContent { PlimailTheme { ShareScreen(state.copy(selected = "c:1", query = "zoe"), object : ShareActions { override fun send() { sent++ } }) } }
        compose.onNodeWithTag("target-c:1").assertDoesNotExist()
        compose.onNodeWithText("Envoyer à annonces").assertIsDisplayed()
        compose.onNodeWithTag("shareSend").assertIsEnabled().performClick()
        assertEquals(1, sent)
    }

    @Test
    fun `the bar tells a share on its way from one that failed`() {
        val retried = mutableListOf<String>()
        compose.setContent {
            PlimailTheme {
                ShareOutboxBar(
                    listOf(OutgoingRow("a", "Omar", 0.4f, null), OutgoingRow("b", "Léa", null, ShareFailure.Closed), OutgoingRow("c", "x", null, null, waiting = true)),
                    onRetry = { retried += it },
                    onDelete = {},
                )
            }
        }
        compose.onNodeWithText("Envoi à Omar").assertIsDisplayed()
        compose.onNodeWithText("Et 1 autre partage").assertIsDisplayed()
        compose.onNodeWithTag("shareRetry-a").assertDoesNotExist()
        compose.onNodeWithTag("shareRetry-b").performClick()
        assertEquals(listOf("b"), retried)
    }
}
