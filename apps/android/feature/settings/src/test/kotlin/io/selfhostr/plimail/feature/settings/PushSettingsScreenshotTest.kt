package io.selfhostr.plimail.feature.settings

import androidx.compose.ui.test.onNodeWithText
import org.junit.Assert.assertFalse
import androidx.compose.runtime.Composable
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

/** Réglages > Notifications with this phone's push in each of its states, light and dark. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class PushSettingsScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val accounts = AccountsUiState(
        accounts = listOf(
            MailAccount("a", "Personnel", "noe@exemple.ch", "#7da9ff"),
            MailAccount("b", "Travail", "noe@atelier.ch", "#2fd17c", notificationsMuted = true),
        ),
        loading = false,
    )

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/settings_push_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/settings_push_${name}_dark.png")
    }

    private fun screen(push: PushUiState, blocked: Boolean = false) =
        shot(push.availability.name.lowercase() + (if (push.enabled) "_on" else "") + (if (blocked) "_blocked" else "") + (push.problem?.let { "_" + it.name.lowercase() } ?: "")) {
            NotificationsScreen(accounts, object : AccountsActions {}, push, object : PushActions {}, blocked)
        }

    @Test
    fun on() = screen(PushUiState(PushAvailability.Ready, enabled = true, preview = io.selfhostr.plimail.core.push.NotificationPreview.Full))

    @Test
    fun off() = screen(PushUiState(PushAvailability.Ready))

    @Test
    fun blocked() = screen(PushUiState(PushAvailability.Ready, enabled = true), blocked = true)

    @Test
    fun noRelay() = screen(PushUiState(PushAvailability.NoServerRelay))

    @Test
    fun noAppConfig() = screen(PushUiState(PushAvailability.NoAppConfig))

    @Test
    fun failed() = screen(PushUiState(PushAvailability.Failed, error = PushError.Network))

    @Test
    fun lost() = screen(PushUiState(PushAvailability.Ready, enabled = true, problem = io.selfhostr.plimail.core.push.PushProblem.NotRegistered))

    @Test
    fun removed() = screen(PushUiState(PushAvailability.Ready, problem = io.selfhostr.plimail.core.push.PushProblem.Removed)).also {
        val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onNodeWithText("Ce téléphone a été retiré", substring = true).fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action!!(layouts)
        assertFalse("the sentence is cut", layouts.single().hasVisualOverflow)
    }
}
