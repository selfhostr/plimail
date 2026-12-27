package io.selfhostr.plimail.feature.rooms

import android.content.Context
import android.view.View
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The full-screen viewer keeps the screen awake while it shows a picture, and lets go of that when it leaves. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ShareViewerWindowTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private object NoShare : ShareViews {
        override fun create(context: Context, shareId: String): ShareView = ShareView(View(context)) {}
    }

    private fun keepOn() = compose.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON != 0

    @Test
    fun `the screen stays on while a picture is shown, also when another screen clears the view's own flag`() {
        var show by mutableStateOf(true)
        compose.setContent {
            if (show) ShareViewer(RoomShare("u1", "u1", "Ada", local = false), NoShare, onBack = {}, camera = true)
        }
        compose.waitForIdle()
        assertTrue(keepOn())
        // The call screen under the viewer sets the view's property false when it leaves: the window flag is independent.
        compose.activity.window.decorView.keepScreenOn = false
        assertTrue(keepOn())
        show = false
        compose.waitForIdle()
        assertFalse(keepOn())
    }

    @Test
    fun `a camera of someone whose sound is off shows the headphones in its label, one with the sound on does not`() {
        var sound by mutableStateOf(SoundBadge.Deafened)
        compose.setContent { ShareViewer(RoomShare("u2", "u2", "Bob", local = false), NoShare, onBack = {}, camera = true, sound = sound) }
        compose.onNodeWithTag("viewerDeafened").assertExists()
        sound = SoundBadge.None
        compose.waitForIdle()
        compose.onNodeWithTag("viewerDeafened").assertDoesNotExist()
    }

    @Test
    fun `a viewer with nothing to show does not hold the screen`() {
        compose.setContent { ShareViewer(null, NoShare, onBack = {}) }
        compose.waitForIdle()
        assertEquals(false, keepOn())
    }

    @Test
    fun `the picture gets a new view when the call was joined again, and the old one is let go`() {
        val made = mutableListOf<View>()
        var released = 0
        val views = ShareViews { context, _ -> ShareView(View(context).also { made += it }) { released++ } }
        var connection by mutableStateOf(1)
        compose.setContent {
            CompositionLocalProvider(LocalCallConnection provides connection) { ShareVideo("u2", views) }
        }
        compose.waitForIdle()
        assertEquals(1, made.size)
        connection = 2
        compose.waitForIdle()
        assertEquals(2, made.size)
        assertEquals(1, released)
        assertTrue(made[1].isAttachedToWindow)
    }
}
