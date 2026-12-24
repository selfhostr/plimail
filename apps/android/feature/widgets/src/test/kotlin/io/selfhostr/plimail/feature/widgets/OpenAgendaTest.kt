package io.selfhostr.plimail.feature.widgets

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.ui.OwnEntry
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class OpenAgendaTest {
    @Test
    fun `a tap on a widget opens the agenda by the app's own entry`() {
        val tap = openAgendaIntent(ApplicationProvider.getApplicationContext())
        assertTrue(OwnEntry.isOwn(tap))
        assertTrue(tap.getBooleanExtra(EXTRA_OPEN_AGENDA, false))
    }
}
