package io.selfhostr.plimail

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ShortcutManager
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.push.CalendarReminderPayload
import io.selfhostr.plimail.core.push.ChatMessagePayload
import io.selfhostr.plimail.core.push.ChatNotifier
import io.selfhostr.plimail.core.push.EXTRA_OPEN_CHAT_ID
import io.selfhostr.plimail.core.push.EXTRA_OPEN_EVENT_ID
import io.selfhostr.plimail.core.push.EXTRA_OPEN_MESSAGE_ID
import io.selfhostr.plimail.core.push.NewMailNotifier
import io.selfhostr.plimail.core.push.NewMailPayload
import io.selfhostr.plimail.core.push.ReminderPushNotifier
import io.selfhostr.plimail.core.ui.OwnEntry
import io.selfhostr.plimail.feature.chat.RecentChat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The door of the app's own notifications and shortcuts is closed to other apps, and they all use it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class OwnEntryDoorTest {
    private val context get() = ApplicationProvider.getApplicationContext<Application>()

    @Test
    fun `the own entry leads to MainActivity, is not exported and answers no implicit intent`() {
        val info = context.packageManager.getActivityInfo(ComponentName(context, OwnEntry.NAME), 0)
        assertFalse(info.exported)
        assertEquals(MainActivity::class.java.name, info.targetActivity)
        val found = context.packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(context.packageName), PackageManager.MATCH_ALL)
        assertEquals(listOf(MainActivity::class.java.name), found.map { it.activityInfo.name })
    }

    /** The intents a tap on what is shown now sends: a mail's group has the same as its last mail. */
    private fun taps(): List<Intent> = shadowOf(context.getSystemService(NotificationManager::class.java)).allNotifications
        .mapNotNull { it.contentIntent }.map { shadowOf(it).savedIntent }

    private fun assertOpens(extra: String, value: String) {
        val taps = taps().filter { it.hasExtra(extra) }
        assertTrue(taps.isNotEmpty())
        for (tap in taps) {
            assertTrue(OwnEntry.isOwn(tap))
            assertEquals(value, OwnEntry.kept(tap).getStringExtra(extra))
            assertFalse(isRedundantLauncherStart(false, tap))
        }
    }

    @Test
    fun `mail, chat and reminder notifications open what they show, by the own entry`() {
        shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        NewMailNotifier(context).show(NewMailPayload(v = 1, type = "new_mail", accountId = "a", folder = "INBOX", count = 1, messageId = "m1"))
        assertOpens(EXTRA_OPEN_MESSAGE_ID, "m1")
        ChatNotifier(context).show(ChatMessagePayload(v = 1, type = "chat_message", conversationId = "c1", conversationName = "support"))
        assertOpens(EXTRA_OPEN_CHAT_ID, "c1")
        ReminderPushNotifier(context).show(CalendarReminderPayload(v = 1, type = "calendar_reminder", key = "e1||5", eventId = "e1", start = "2099-01-01T10:00:00Z"))
        assertOpens(EXTRA_OPEN_EVENT_ID, "e1")
    }

    @Test
    fun `a conversation's shortcut opens it by the own entry`() {
        ShareShortcuts.apply(context, ShortcutPlan.Publish(listOf(RecentChat("c1", "Ada"))))
        val open = context.getSystemService(ShortcutManager::class.java).dynamicShortcuts.single().intent!!
        assertTrue(OwnEntry.isOwn(open))
        assertEquals("c1", open.getStringExtra(EXTRA_OPEN_CHAT_ID))
    }

    @Test
    fun `a shortcut of an earlier version is made again, and opens its conversation`() {
        val before = Intent(Intent.ACTION_VIEW).setClass(context, MainActivity::class.java).putExtra(EXTRA_OPEN_CHAT_ID, "c1")
        ShortcutManagerCompat.pushDynamicShortcut(context, ShortcutInfoCompat.Builder(context, "c1").setShortLabel("Ada").setIntent(before).build())
        ShareShortcuts.renew(context)
        val now = context.getSystemService(ShortcutManager::class.java).dynamicShortcuts.single()
        assertEquals("Ada", now.shortLabel)
        assertTrue(OwnEntry.isOwn(now.intent))
        assertEquals("c1", now.intent!!.getStringExtra(EXTRA_OPEN_CHAT_ID))
    }
}
