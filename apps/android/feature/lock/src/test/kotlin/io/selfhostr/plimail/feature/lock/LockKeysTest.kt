package io.selfhostr.plimail.feature.lock

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A key hit by mistake costs a try: no message, whatever the screen and the text size, moves one. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class LockKeysTest(private val scale: Float) {
    @get:Rule
    val compose = createComposeRule()

    private val calm = LockUiState(initial = "N", pinLength = 4)

    private fun keysStay(name: String) {
        var state by mutableStateOf(calm)
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
                PlimailTheme(dark = false) { LockScreen(state, object : LockActions {}) }
            }
        }
        val keys = (0..9).map { it.toString() } + "Se déconnecter"
        fun places() = keys.map { compose.onNodeWithText(it).getUnclippedBoundsInRoot() }
        val before = places()
        val screen = compose.onRoot().getUnclippedBoundsInRoot()
        // All of them on the screen, large enough, none over another.
        for ((key, at) in keys.zip(before)) {
            assertTrue("$key $at in $screen", at.top >= 0.dp && at.bottom <= screen.bottom && at.left >= 0.dp && at.right <= screen.right)
            assertTrue("$key $at", at.bottom - at.top >= 40.dp)
        }
        assertTrue("$before", before[1].bottom <= before[4].top && before[7].bottom <= before[0].top)
        val said = listOf(
            calm.copy(entered = 2),
            calm.copy(triesLeft = 3),
            calm.copy(triesLeft = 1),
            calm.copy(busy = true, entered = 4),
            calm.copy(error = LockError.WrongPin),
            calm.copy(error = LockError.WrongPin, triesLeft = 4),
            calm.copy(error = LockError.WrongPinOffline, triesLeft = 1),
            calm.copy(error = LockError.Network),
            calm.copy(error = LockError.Failed),
            calm.copy(pinLength = null, entered = 5),
            calm,
        )
        for (next in said) {
            state = next
            compose.waitForIdle()
            assertEquals("$next", before, places())
            // Its first lines at least are there to read.
            val message = compose.onNodeWithTag(MESSAGE_TAG).getUnclippedBoundsInRoot()
            assertTrue("$next $message", message.top >= 0.dp && message.top + 30.dp <= before[1].top || message.right <= before[1].left)
        }
        state = calm.copy(error = LockError.Network)
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/lock_keys_${name}_$scale.png")
    }

    @Test
    @Config(qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
    fun phone() = keysStay("phone")

    @Test
    @Config(qualifiers = "fr-rFR-w320dp-h568dp-xhdpi")
    fun smallPhone() = keysStay("small")

    @Test
    @Config(qualifiers = "fr-rFR-w844dp-h390dp-land-xxhdpi")
    fun landscape() = keysStay("landscape")

    @Test
    @Config(qualifiers = "fr-rFR-w568dp-h320dp-land-xhdpi")
    fun smallLandscape() = keysStay("small_landscape")

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "text {0}")
        fun scales() = listOf(1.0f, 2.0f)
    }
}
