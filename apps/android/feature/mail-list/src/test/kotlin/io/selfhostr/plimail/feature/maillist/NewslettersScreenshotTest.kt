package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.maillist.data.NewsSender
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The Newsletters page and its question, light, dark and with very large text. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w360dp-h740dp-xxhdpi")
class NewslettersScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun sender(name: String, count: Int, method: String = "one-click", state: String? = null, writesAgain: Int? = null, account: String = ACCOUNT_A) =
        NewsSender(
            account, "${name.lowercase().replace(' ', '-')}@exemple.ch", name, count, lastMessageId = "m", method = method,
            site = "desabo.velo-passion.example", state = state, stateAt = "2026-12-02T10:00:00.000Z", writesAgain = writesAgain,
        )

    private val state = NewsUiState(
        loading = false,
        now = NOON,
        total = 5,
        accounts = mapOf(
            ACCOUNT_A to AccountChip(ACCOUNT_A, "PE", 0xFF4F8CFF, "Perso"),
            ACCOUNT_B to AccountChip(ACCOUNT_B, "TR", 0xFFE0604A, "Travail"),
        ),
        senders = listOf(
            sender("Optique Belvoir", 8, state = "done", writesAgain = 12),
            sender("Jardin Facile", 4, method = "page", state = "page"),
            sender("Lumen Déco", 52),
            sender("La Gazette du Lac", 90, account = ACCOUNT_B),
            sender("Studio Pixel", 3, state = "done"),
        ),
    )

    private fun shots(name: String, scale: Float? = null, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, scale ?: 1f)) {
                PlimailTheme(dark = dark) { Box(Modifier.background(PlimailTheme.colors.canvas)) { content() } }
            }
        }
        val suffix = if (scale == null) "" else "_large"
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/news_${name}${suffix}_light.png")
        if (scale == null) {
            dark = true
            compose.waitForIdle()
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/news_${name}_dark.png")
        }
    }

    @Test
    fun list() {
        shots("list") { NewslettersScreen(state, object : NewsActions {}) }
        assertEquals(2, compose.onAllNodesWithText("Se désabonner", useUnmergedTree = true).fetchSemanticsNodes().size)
    }

    @Test
    fun `list in very large text`() {
        shots("list", scale = 2f) { NewslettersScreen(state, object : NewsActions {}) }
    }

    @Test
    fun offline() = shots("offline") { NewslettersScreen(state.copy(offline = true), object : NewsActions {}) }

    @Test
    fun question() {
        shots("question") { UnsubscribeQuestion(sender("Vélo Passion", 6, method = "page"), OldMails.Keep, object : NewsActions {}) }
        compose.onNodeWithText("desabo.velo-passion.example", substring = true).assertIsDisplayed()
    }

    @Test
    fun `question in very large text`() = shots("question", scale = 2f) {
        UnsubscribeQuestion(sender("Vélo Passion", 6, method = "page"), OldMails.Keep, object : NewsActions {})
    }

    @Test
    fun `the mailboxes with the two entries`() = shots("boxes") {
        MailboxesScreen(MailboxesUiState(unreadTotal = 4, loading = false, promotions = 3, newsletters = true, scheduled = 1), object : MailboxesActions {})
    }
}
