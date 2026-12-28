package io.selfhostr.plimail.feature.compose.scheduled

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.api.models.ScheduledSendStatus
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-w390dp-h844dp-xxhdpi")
class ScheduledScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val now = Instant.parse("2026-12-26T10:00:00Z")
    private val list = ScheduledUiState(
        loading = false,
        addresses = mapOf("a1" to "noe@exemple.ch", "a2" to "support@exemple.ch"),
        messages = listOf(
            scheduled(ScheduledSendStatus.SCHEDULED, "1"),
            scheduled(ScheduledSendStatus.UNCERTAIN, "2", subject = "Une offre dont l'objet est bien plus long que la largeur du téléphone"),
            scheduled(ScheduledSendStatus.SENDING, "3", subject = "Facture 12"),
            scheduled(ScheduledSendStatus.FAILED, "4", subject = "", failureCode = "smtp_rejected", failureDetail = "550 5.1.1 User unknown"),
            scheduled(ScheduledSendStatus.PAUSED, "5", pauseReason = "restored"),
            scheduled(ScheduledSendStatus.SENT, "6", sentAt = "2026-12-25T10:00:00Z"),
        ),
    )

    private fun shot(name: String, state: ScheduledUiState) {
        var dark by mutableStateOf(false)
        var scale by mutableStateOf(1f)
        compose.setContent { PlimailTheme(dark = dark) { AtFontScale(scale) { ScheduledScreen(state, object : ScheduledActions {}, now) } } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/scheduled_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/scheduled_${name}_dark.png")
        dark = false
        scale = 2f
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/scheduled_${name}_large.png")
        compose.assertAccessible()
    }

    @Test
    fun list() = shot("list", list)

    @Test
    fun end() = shot("end", list.copy(messages = list.messages!!.drop(3), failed = true))

    @Test
    fun empty() = shot("empty", ScheduledUiState(loading = false, messages = emptyList()))

    @Test
    fun offline() = shot("offline", ScheduledUiState(loading = false, offline = true))

    @Test
    fun failed() = shot("failed", ScheduledUiState(loading = false, failed = true))
}
