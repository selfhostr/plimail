package io.selfhostr.plimail.feature.maillist

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The bottom bar while a tab is held down: the press ripple stays in the icon's capsule (Material 3 indicator)
 * instead of filling the tab's whole square.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class TabBarPressScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun pressed(dark: Boolean, name: String) {
        compose.setContent { PlimailTheme(dark = dark) { MainTabBar(selected = MainTab.Mail, onSelect = {}) } }
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        compose.onNodeWithTag("tab-agenda").performTouchInput { down(center) }
        compose.mainClock.advanceTimeBy(400)
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/tabbar_pressed_$name.png")
        compose.onNodeWithTag("tab-agenda").performTouchInput { up() }
        compose.mainClock.autoAdvance = true
    }

    @Test
    fun pressedTabLight() = pressed(dark = false, name = "light")

    @Test
    fun pressedTabDark() = pressed(dark = true, name = "dark")
}
