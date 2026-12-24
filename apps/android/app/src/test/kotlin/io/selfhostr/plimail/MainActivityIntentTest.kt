package io.selfhostr.plimail

import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.viewModels
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.push.EXTRA_OPEN_CHAT_ID
import io.selfhostr.plimail.core.push.EXTRA_OPEN_MESSAGE_ID
import io.selfhostr.plimail.core.ui.OwnEntry
import io.selfhostr.plimail.feature.compose.MailtoLink
import io.selfhostr.plimail.feature.rooms.EXTRA_OPEN_CALL
import io.selfhostr.plimail.feature.widgets.EXTRA_OPEN_AGENDA
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The real activity in the real application: what it takes from an intent, by the door it came by. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class MainActivityIntentTest {
    private val context get() = ApplicationProvider.getApplicationContext<PlimailApplication>()

    private fun Intent.loaded() = putExtra(EXTRA_OPEN_MESSAGE_ID, "m1").putExtra(EXTRA_OPEN_CHAT_ID, "c1")
        .putExtra(EXTRA_OPEN_CALL, true).putExtra(EXTRA_OPEN_AGENDA, true)
        .putExtra("android-support-nav:controller:deepLinkIds", intArrayOf(1, 2))
        .putExtra("android-support-nav:controller:deepLinkExtras", Bundle().apply { putString("roomId", "r1") })

    private val outside get() = Intent(Intent.ACTION_VIEW, Uri.parse("plimail://x")).setComponent(ComponentName(context, MainActivity::class.java)).loaded()

    private val MainActivity.model get() = viewModels<AppViewModel>().value

    private fun assertNothingAsked(activity: MainActivity) {
        assertNull(activity.intent.extras)
        assertNull(activity.intent.data)
        with(activity.model) {
            assertNull(openMessage.value)
            assertNull(openChat.value)
            assertNull(pendingMailto.value)
            assertFalse(openCall.value)
            assertFalse(openAgenda.value)
        }
    }

    @Test
    fun `an outside app starts the app, and nothing more`() = assertNothingAsked(Robolectric.buildActivity(MainActivity::class.java, outside).create().get())

    @Test
    fun `an outside app's link in the shape of the hand-off is not one`() {
        val forged = MailtoHandOff.intentFor(context, MailtoLink(to = listOf("a@b.ch"))).setComponent(ComponentName(context, MainActivity::class.java))
        assertNothingAsked(Robolectric.buildActivity(MainActivity::class.java, forged).create().get())
    }

    @Test
    fun `nor while it runs`() {
        val running = Robolectric.buildActivity(MainActivity::class.java, Intent(Intent.ACTION_MAIN)).create()
        running.newIntent(outside)
        assertNothingAsked(running.get())
    }

    @Test
    fun `nor when the system starts it again after the process was killed`() {
        val first = Robolectric.buildActivity(MainActivity::class.java, outside).create().start().resume()
        val state = Bundle()
        first.pause().stop().saveInstanceState(state)
        // The system gives the activity the intent it was first started with.
        assertNothingAsked(Robolectric.buildActivity(MainActivity::class.java, outside).create(state).get())
    }

    @Test
    fun `the app's own entry opens what it asks for, at the start and while it runs`() {
        val started = Robolectric.buildActivity(MainActivity::class.java, OwnEntry.intent(context).loaded()).create().get().model
        assertEquals("m1", started.openMessage.value)
        assertEquals("c1", started.openChat.value?.id)
        assertTrue(started.openCall.value)
        assertTrue(started.openAgenda.value)
        val running = Robolectric.buildActivity(MainActivity::class.java, Intent(Intent.ACTION_MAIN)).create()
        running.newIntent(MailtoHandOff.intentFor(context, MailtoLink(to = listOf("a@b.ch"))))
        assertEquals(listOf("a@b.ch"), running.get().model.pendingMailto.value?.to)
    }
}
