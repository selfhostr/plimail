package io.selfhostr.plimail

import android.app.Application
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.ui.OwnEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class MailtoEntryTest {
    private val context get() = ApplicationProvider.getApplicationContext<Application>()

    private fun resolve(action: String, uri: String) =
        context.packageManager.queryIntentActivities(
            Intent(action, Uri.parse(uri)).addCategory(Intent.CATEGORY_DEFAULT).addCategory(Intent.CATEGORY_BROWSABLE), PackageManager.MATCH_DEFAULT_ONLY,
        ).map { it.activityInfo.name }

    @Test
    fun `mailto SENDTO and VIEW resolve to the entry activity only`() {
        assertEquals(listOf(MailtoEntryActivity::class.java.name), resolve(Intent.ACTION_SENDTO, "mailto:a@b.ch"))
        assertEquals(listOf(MailtoEntryActivity::class.java.name), resolve(Intent.ACTION_VIEW, "mailto:a@b.ch?subject=x"))
        assertTrue(resolve(Intent.ACTION_VIEW, "https://b.ch").isEmpty())
    }

    @Test
    fun `the entry activity has no history, no recents and an empty affinity`() {
        val info = context.packageManager.getActivityInfo(
            android.content.ComponentName(context, MailtoEntryActivity::class.java), 0,
        )
        assertTrue(info.flags and android.content.pm.ActivityInfo.FLAG_NO_HISTORY != 0)
        assertTrue(info.flags and android.content.pm.ActivityInfo.FLAG_EXCLUDE_FROM_RECENTS != 0)
        // Robolectric reads an empty affinity as null; either way it is not the app's own task.
        assertTrue(info.taskAffinity.isNullOrEmpty())
    }

    @Test
    fun `MainActivity keeps the standard launch mode and no mailto filter`() {
        val info = context.packageManager.getActivityInfo(android.content.ComponentName(context, MainActivity::class.java), 0)
        assertEquals(android.content.pm.ActivityInfo.LAUNCH_MULTIPLE, info.launchMode)
        assertFalse(resolve(Intent.ACTION_SENDTO, "mailto:a@b.ch").contains(MainActivity::class.java.name))
    }

    @Test
    fun `the entry activity forwards only the parsed link to MainActivity`() {
        val outside = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:a@b.ch?subject=Hi&attach=/x"))
            .putExtra(Intent.EXTRA_CC, arrayOf("c@d.ch"))
            .putExtra("secret", "leak")
            .putExtra(Intent.EXTRA_STREAM, Uri.parse("content://x/y"))
        Robolectric.buildActivity(MailtoEntryActivity::class.java, outside).create()
        val started = shadowOf(context).nextStartedActivity
        assertNotNull(started)
        assertEquals(MailtoHandOff.ACTION, started.action)
        assertTrue(OwnEntry.isOwn(started))
        assertNull(started.data)
        assertFalse(started.hasExtra("secret"))
        assertFalse(started.hasExtra(Intent.EXTRA_STREAM))
        val link = MailtoHandOff.read(started)!!
        assertEquals(listOf("a@b.ch"), link.to)
        assertEquals(listOf("c@d.ch"), link.cc)
        assertEquals("Hi", link.subject)
    }

    @Test
    fun `a link that is not mailto, or another action, forwards nothing`() {
        Robolectric.buildActivity(MailtoEntryActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse("https://b.ch"))).create()
        Robolectric.buildActivity(MailtoEntryActivity::class.java, Intent(Intent.ACTION_SEND, Uri.parse("mailto:a@b.ch"))).create()
        assertNull(shadowOf(context).nextStartedActivity)
    }

    @Test
    fun `MainActivity reads no outside intent as a link`() {
        assertNull(MailtoHandOff.read(Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:a@b.ch"))))
        assertNull(MailtoHandOff.read(Intent(MailtoHandOff.ACTION).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)))
    }
}
