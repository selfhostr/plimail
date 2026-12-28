package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Réglages > Promotions and its question, light, dark and with very large text. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w360dp-h740dp-xxhdpi")
class PromotionsSettingsScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val state = PromoSettingsUiState(
        loading = false,
        accounts = listOf(
            PromoRow("a", "Perso", 0xFF4F8CFF, on = true, available = true),
            PromoRow("b", "Travail", 0xFFE0604A, on = false, available = true),
            PromoRow("c", "Gmail", 0xFF2FA36B, on = false, available = false, reason = "gmail"),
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
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/promo_${name}${suffix}_light.png")
        if (scale == null) {
            dark = true
            compose.waitForIdle()
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/promo_${name}_dark.png")
        }
    }

    @Test
    fun settings() {
        shots("settings") { PromotionsSettingsScreen(state, object : PromoActions {}) }
        compose.onNodeWithText("Gmail les trie déjà lui-même.").assertExists()
    }

    @Test
    fun `settings in very large text`() = shots("settings", scale = 2f) { PromotionsSettingsScreen(state, object : PromoActions {}) }

    @Test
    fun `offline the switches wait`() {
        shots("offline") { PromotionsSettingsScreen(state.copy(offline = true), object : PromoActions {}) }
        compose.onNodeWithText("Perso").assertIsNotEnabled()
    }

    @Test
    fun question() = shots("question") { PromotionsQuestion(PromoQuestion.FileRecent("a", 42), object : PromoActions {}) }

    @Test
    fun `question in very large text`() = shots("question", scale = 2f) { PromotionsQuestion(PromoQuestion.PutBack("a", 42), object : PromoActions {}) }
}
