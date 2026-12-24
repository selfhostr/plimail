package io.selfhostr.plimail.core.push

import android.Manifest
import android.app.Application
import android.app.KeyguardManager
import android.app.NotificationManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** What a pushed notification shows, and what it lets do on a locked phone. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class NoticesShownTest {
    private val context = RuntimeEnvironment.getApplication()
    private val manager = context.getSystemService(NotificationManager::class.java)

    @Before
    fun allow() = shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)

    @Test
    fun `the actions of a mail ask for the phone to be unlocked`() {
        val payload = NewMailPayload.parse(
            """{"v":1,"type":"new_mail","accountId":"a1","folder":"INBOX","count":1,"messageId":"m1","from":"Léa","subject":"Bonjour"}""".toByteArray(),
        )!!
        NewMailNotifier(context).show(payload)
        val actions = manager.activeNotifications.flatMap { it.notification.actions.orEmpty().toList() }
        assertEquals(2, actions.size)
        assertTrue(actions.all { it.isAuthenticationRequired })
        val keyguard = shadowOf(context.getSystemService(KeyguardManager::class.java))
        keyguard.setIsDeviceLocked(true)
        assertTrue(phoneLocked(context))
        keyguard.setIsDeviceLocked(false)
        assertFalse(phoneLocked(context))
    }

    @Test
    fun `with the previews off a pushed reminder names nothing, whatever the server put in it`() {
        val payload = CalendarReminderPayload(
            v = 1, type = CalendarReminderPayload.TYPE, key = "k", eventId = "e", summary = "Entretien", location = "Bureau 4", start = "2026-12-24T10:00:00Z", allDay = false,
        )
        fun shown(hidden: Boolean): String {
            ReminderPushNotifier(context).show(payload, hidden)
            return manager.activeNotifications.single { it.tag == "reminder:k" }.notification.extras
                .let { "${it.getCharSequence("android.title")} ${it.getCharSequence("android.text")}" }
        }
        assertTrue(shown(hidden = false).let { "Entretien" in it && "Bureau 4" in it })
        assertFalse(shown(hidden = true).let { "Entretien" in it || "Bureau 4" in it })
    }
}
