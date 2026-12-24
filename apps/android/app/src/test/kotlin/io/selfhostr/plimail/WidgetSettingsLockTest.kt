package io.selfhostr.plimail

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.view.WindowManager
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.feature.widgets.AgendaWidgetConfigureActivity
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

/** The settings of a widget name the accounts and the calendars: with a PIN due, they do not open. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class WidgetSettingsLockTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val app get() = ApplicationProvider.getApplicationContext<PlimailApplication>()

    private fun open() = Robolectric.buildActivity(AgendaWidgetConfigureActivity::class.java, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 7))
        .create().start().resume().visible().get()

    /** Set from outside: a session, which a real lock needs, is sealed by the Keystore, absent here. */
    @Suppress("UNCHECKED_CAST")
    private fun locked() {
        val state = AppLock::class.java.getDeclaredField("_locked").apply { isAccessible = true }.get(app.appLock) as MutableStateFlow<Boolean>
        state.value = true
        assertTrue(app.appLock.locked.value)
    }

    @Test
    fun `locked, they close and say why`() {
        locked()
        val settings = open()
        assertTrue(settings.isFinishing)
        assertTrue(settings.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
        assertEquals("Déverrouillez Plimail, puis choisissez les calendriers du widget.", ShadowToast.getTextOfLatestToast())
    }

    @Test
    fun `without a lock they open`() {
        val settings = open()
        assertFalse(settings.isFinishing)
        compose.onNodeWithText("Calendriers").assertExists()
    }
}
