package io.selfhostr.plimail.feature.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-w360dp-h780dp-xxhdpi")
class TitleBarTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun `the title never runs under Enregistrer, whatever the text size`() {
        var scale by mutableFloatStateOf(1f)
        val title = "Modifier le compte"
        compose.setContent {
            PlimailTheme { AtFontScale(scale) { SettingsSubScreen(title, onBack = {}, action = { SaveAction(false) {} }) {} } }
        }
        for (size in listOf(1f, 1.3f, 1.5f, 2f)) {
            scale = size
            compose.waitForIdle()
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/settings_title_$size.png")
            val text = compose.onNodeWithText(title).getUnclippedBoundsInRoot()
            val save = compose.onNodeWithText("Enregistrer").getUnclippedBoundsInRoot()
            assertTrue("$size: $text and $save", text.right <= save.left || text.top >= save.bottom)
            assertTrue("$size: $text out of the screen", text.left >= 0.dp && text.right <= 360.dp)
        }
    }

    @Test
    fun `without a wide action the title stays in the middle`() {
        compose.setContent { PlimailTheme { SettingsSubScreen("Apparence", onBack = {}) {} } }
        val text = compose.onNodeWithText("Apparence").getUnclippedBoundsInRoot()
        assertEquals(180f, (text.left + text.right).value / 2, 1f)
    }
}
