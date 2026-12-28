package io.selfhostr.plimail.core.ui

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class OwnEntryTest {
    private val context get() = RuntimeEnvironment.getApplication()

    @Test
    fun `an intent of the app's own entry is kept as it is`() {
        val own = OwnEntry.intent(context).putExtra("open", "m1")
        assertTrue(OwnEntry.isOwn(own))
        assertSame(own, OwnEntry.kept(own))
    }

    @Test
    fun `of any other intent only the start of the app stays`() {
        val main = ComponentName(context.packageName, "io.selfhostr.plimail.MainActivity")
        val outside = Intent(Intent.ACTION_VIEW, Uri.parse("android-app://x/y")).setComponent(main).putExtra("open", "m1")
        assertFalse(OwnEntry.isOwn(outside))
        val kept = OwnEntry.kept(outside)
        assertEquals(Intent.ACTION_MAIN, kept.action)
        assertEquals(main, kept.component)
        assertNull(kept.data)
        assertNull(kept.extras)
        assertNull(OwnEntry.kept(null).extras)
    }
}
