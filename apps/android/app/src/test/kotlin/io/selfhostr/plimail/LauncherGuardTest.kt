package io.selfhostr.plimail

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.ui.OwnEntry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class LauncherGuardTest {
    private val launcher get() = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

    @Test
    fun `the icon over a task started by something else is a second instance`() = assertTrue(isRedundantLauncherStart(false, launcher))

    @Test
    fun `the icon starting the task is the normal first start`() = assertFalse(isRedundantLauncherStart(true, launcher))

    @Test
    fun `hand-offs of a mailto, a share or a notification are never closed`() {
        assertFalse(isRedundantLauncherStart(false, Intent(MailtoHandOff.ACTION)))
        assertFalse(isRedundantLauncherStart(false, Intent(Intent.ACTION_SEND)))
        assertFalse(isRedundantLauncherStart(false, Intent(Intent.ACTION_MAIN)))
        assertFalse(isRedundantLauncherStart(false, null))
        assertFalse(isRedundantLauncherStart(false, OwnEntry.intent(ApplicationProvider.getApplicationContext())))
    }

    @Test
    fun `MainActivity shares its task with no other app`() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        for (name in listOf(MainActivity::class.java.name, OwnEntry.NAME)) {
            assertTrue(context.packageManager.getActivityInfo(ComponentName(context, name), 0).taskAffinity.isNullOrEmpty())
        }
    }
}
