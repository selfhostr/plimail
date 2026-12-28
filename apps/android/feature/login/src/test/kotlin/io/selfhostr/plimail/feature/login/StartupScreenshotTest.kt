package io.selfhostr.plimail.feature.login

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

/** The start-up screen after the system splash, light and dark. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class StartupScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun startup() {
        var dark by mutableStateOf(false)
        // The spinner is indeterminate: a few hundred ms in, it shows its arc rather than the first frame's dot.
        compose.mainClock.autoAdvance = false
        compose.setContent { PlimailTheme(dark = dark) { StartupScreen() } }
        compose.mainClock.advanceTimeBy(600)
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/startup_light.png")
        dark = true
        compose.mainClock.advanceTimeBy(600)
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/startup_dark.png")
    }
}
