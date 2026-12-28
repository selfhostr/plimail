package io.selfhostr.plimail.feature.settings

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.height
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** « Adresse de secours » at 1.0, 1.5 and 2.0 of the system's text size, on a small screen. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w320dp-h568dp-xxhdpi")
class RecoveryLargeTextTest {
    @get:Rule
    val compose = createComposeRule()

    private var scale by mutableStateOf(1f)

    private fun show(state: RecoveryUiState) = compose.setContent {
        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
            PlimailTheme { key(scale) { RecoveryAddressScreen(state, object : RecoveryAddressActions {}) } }
        }
    }

    @Test
    fun `the address stands under its label, whole, at every size, and the empty sentence does not cover it`() {
        show(RecoveryUiState(loaded = true, email = "une.adresse.vraiment.longue.pour.tester@exemple-de-domaine.org", pending = "nouvelle@exemple.org"))
        for (size in listOf(1f, 1.5f, 2f)) {
            scale = size
            compose.waitForIdle()
            val label = compose.onNodeWithText("Adresse actuelle").getUnclippedBoundsInRoot()
            val value = compose.onNodeWithTag("recoveryCurrent").getUnclippedBoundsInRoot()
            assertTrue("at $size the value is under the label", value.top >= label.bottom - 1.dp)
            assertTrue("at $size the label is on one line, not cut word by word", label.height <= 26.dp * size)
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/recovery_$size.png")
            compose.onNodeWithTag("recoveryChange").performScrollTo().assertIsDisplayed()
        }
    }

    @Test
    fun `with no address the sentence is under the label too`() {
        show(RecoveryUiState(loaded = true))
        for (size in listOf(1f, 1.5f, 2f)) {
            scale = size
            compose.waitForIdle()
            val label = compose.onNodeWithText("Adresse actuelle").getUnclippedBoundsInRoot()
            val value = compose.onNodeWithTag("recoveryCurrent").getUnclippedBoundsInRoot()
            assertTrue("at $size the sentence is under the label", value.top >= label.bottom - 1.dp)
        }
    }

    @Test
    fun `the title of the page is on two lines at a large size, not cut`() {
        show(RecoveryUiState(loaded = true))
        scale = 2f
        compose.waitForIdle()
        val title = compose.onNodeWithText("Adresse de secours").getUnclippedBoundsInRoot()
        assertTrue("two lines: ${title.height}", title.height > 45.dp)
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/recovery_title_2.0.png")
    }
}
