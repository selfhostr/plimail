package io.selfhostr.plimail.core.ui

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The channels of mail, chat and calendar, and what a user's earlier choices become when the channel gets its sound. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class NoticesTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val manager get() = context.getSystemService(NotificationManager::class.java)

    private fun old(kind: NoticeKind, importance: Int, configure: NotificationChannel.() -> Unit = {}) {
        manager.createNotificationChannel(NotificationChannel(kind.legacyChannelId, "old", importance).apply(configure))
    }

    @Test
    fun `without an old channel the new one has the kind's importance, sound and vibration`() {
        NoticeKind.entries.forEach { kind ->
            Notices.ensureChannel(context, kind)
            val channel = manager.getNotificationChannel(kind.channelId)
            assertEquals(kind.importance, channel.importance)
            assertEquals(Notices.soundUri(context, kind), channel.sound)
            assertEquals(android.media.AudioAttributes.USAGE_NOTIFICATION, channel.audioAttributes.usage)
            assertTrue(channel.shouldVibrate())
            assertTrue(kind.vibration.contentEquals(channel.vibrationPattern))
        }
    }

    @Test
    fun `the kinds differ by channel id, sound, vibration and group`() {
        val kinds = NoticeKind.entries
        assertEquals(3, kinds.map { it.channelId }.toSet().size)
        assertEquals(3, kinds.map { it.sound }.toSet().size)
        assertEquals(3, kinds.map { it.vibration.toList() }.toSet().size)
        assertNotEquals(NoticeKind.Chat.group, NoticeKind.Calendar.group)
        assertNull(NoticeKind.Mail.group)
        kinds.forEach { assertNotEquals(it.channelId, it.legacyChannelId) }
    }

    @Test
    fun `an untouched old channel is replaced and carries only its importance`() {
        old(NoticeKind.Chat, NotificationManager.IMPORTANCE_DEFAULT)
        Notices.ensureChannel(context, NoticeKind.Chat)
        assertNull(manager.getNotificationChannel(NoticeKind.Chat.legacyChannelId))
        val channel = manager.getNotificationChannel(NoticeKind.Chat.channelId)
        assertEquals(NotificationManager.IMPORTANCE_DEFAULT, channel.importance)
        assertEquals(Notices.soundUri(context, NoticeKind.Chat), channel.sound)
        assertTrue(NoticeKind.Chat.vibration.contentEquals(channel.vibrationPattern))
    }

    @Test
    fun `a blocked old channel stays blocked`() {
        old(NoticeKind.Mail, NotificationManager.IMPORTANCE_NONE)
        Notices.ensureChannel(context, NoticeKind.Mail)
        assertEquals(NotificationManager.IMPORTANCE_NONE, manager.getNotificationChannel(NoticeKind.Mail.channelId).importance)
        assertNull(manager.getNotificationChannel(NoticeKind.Mail.legacyChannelId))
    }

    @Test
    fun `a sound the user chose, or silenced, goes over`() {
        val own = android.net.Uri.parse("content://media/internal/audio/media/42")
        old(NoticeKind.Calendar, NotificationManager.IMPORTANCE_HIGH) { setSound(own, audioAttributes) }
        old(NoticeKind.Mail, NotificationManager.IMPORTANCE_DEFAULT) { setSound(null, null) }
        Notices.ensureChannel(context, NoticeKind.Calendar)
        Notices.ensureChannel(context, NoticeKind.Mail)
        assertEquals(own, manager.getNotificationChannel(NoticeKind.Calendar.channelId).sound)
        assertNull(manager.getNotificationChannel(NoticeKind.Mail.channelId).sound)
    }

    @Test
    fun `a vibration the user chose goes over, and an untouched one takes the kind pattern`() {
        old(NoticeKind.Chat, NotificationManager.IMPORTANCE_HIGH) { vibrationPattern = longArrayOf(0, 500) }
        Notices.ensureChannel(context, NoticeKind.Chat)
        val chat = manager.getNotificationChannel(NoticeKind.Chat.channelId)
        assertTrue(chat.shouldVibrate())
        assertTrue(longArrayOf(0, 500).contentEquals(chat.vibrationPattern))
        // Untouched channels do not vibrate by default: the kind's own pattern applies, as for a new install.
        val settings = Notices.settingsFor(NoticeKind.Mail, Notices.soundUri(context, NoticeKind.Mail), null)
        assertTrue(settings.vibrate)
    }

    @Test
    fun `an existing new channel keeps the user's settings and a lingering old one goes`() {
        Notices.ensureChannel(context, NoticeKind.Chat)
        manager.getNotificationChannel(NoticeKind.Chat.channelId).let {
            // What the user does in the system settings.
            val copy = NotificationChannel(it.id, it.name, NotificationManager.IMPORTANCE_LOW)
            manager.deleteNotificationChannel(it.id)
            manager.createNotificationChannel(copy)
        }
        old(NoticeKind.Chat, NotificationManager.IMPORTANCE_HIGH)
        Notices.ensureChannel(context, NoticeKind.Chat)
        assertEquals(NotificationManager.IMPORTANCE_LOW, manager.getNotificationChannel(NoticeKind.Chat.channelId).importance)
        assertNull(manager.getNotificationChannel(NoticeKind.Chat.legacyChannelId))
    }

    @Test
    fun `the second notification of a kind does not lower its channel`() {
        NoticeKind.entries.forEach { kind ->
            Notices.ensureChannel(context, kind)
            Notices.ensureChannel(context, kind)
            assertEquals(kind.importance, manager.getNotificationChannel(kind.channelId).importance)
        }
    }

    @Test
    fun `the sound of a channel is named, not numbered, so the next build still finds it`() {
        assertEquals("android.resource://${context.packageName}/raw/notify_chat", Notices.soundUri(context, NoticeKind.Chat).toString())
        assertEquals("android.resource://${context.packageName}/raw/notify_mail", Notices.soundUri(context, NoticeKind.Mail).toString())
        assertEquals("android.resource://${context.packageName}/raw/notify_calendar", Notices.soundUri(context, NoticeKind.Calendar).toString())
    }

    @Test
    fun `the group's summary goes with the last notification, not before`() {
        shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        Notices.ensureChannel(context, NoticeKind.Chat)
        listOf("chat:a", "chat:b").forEach {
            val n = NotificationCompat.Builder(context, NoticeKind.Chat.channelId).setSmallIcon(android.R.drawable.ic_dialog_info).setGroup(NoticeKind.Chat.group).build()
            manager.notify(it, 3, n)
        }
        Notices.postSummary(context, NoticeKind.Chat, android.R.drawable.ic_dialog_info)
        assertEquals(3, manager.activeNotifications.size)
        // Stacked, the summary still says the kind's name.
        val summary = manager.activeNotifications.single { it.tag == "summary:Chat" }.notification
        assertEquals(context.getString(NoticeKind.Chat.label), summary.extras.getCharSequence(NotificationCompat.EXTRA_SUB_TEXT).toString())
        Notices.cancel(context, NoticeKind.Chat, "chat:a", 3)
        assertEquals(setOf("chat:b", "summary:Chat"), manager.activeNotifications.map { it.tag }.toSet())
        Notices.cancel(context, NoticeKind.Chat, "chat:b", 3)
        assertEquals(0, manager.activeNotifications.size)
    }

    @Test
    fun `a mail account's summary goes with its last message, and another account's stays`() {
        shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        Notices.ensureChannel(context, NoticeKind.Mail)
        fun post(tag: String, id: Int, group: String, summary: Boolean = false) = manager.notify(
            tag,
            id,
            NotificationCompat.Builder(context, NoticeKind.Mail.channelId).setSmallIcon(android.R.drawable.ic_dialog_info).setGroup(group).setGroupSummary(summary).build(),
        )
        post("mail:m1", 1, "account:a"); post("mail:m2", 1, "account:a"); post("account:a", 2, "account:a", summary = true)
        post("mail:m3", 1, "account:b"); post("account:b", 2, "account:b", summary = true)
        val summary = { group: String -> group to 2 }
        Notices.cancelGrouped(context, "mail:m1", 1, summary)
        assertEquals(setOf("mail:m2", "account:a", "mail:m3", "account:b"), manager.activeNotifications.map { it.tag }.toSet())
        Notices.cancelGrouped(context, "mail:m2", 1, summary)
        assertEquals(setOf("mail:m3", "account:b"), manager.activeNotifications.map { it.tag }.toSet())
        // A notification already gone changes nothing.
        Notices.cancelGrouped(context, "mail:m2", 1, summary)
        assertEquals(setOf("mail:m3", "account:b"), manager.activeNotifications.map { it.tag }.toSet())
    }

    @Test
    fun `the kind leads the sub text, with the colour and the category`() {
        assertEquals("Discussion", Notices.subText("Discussion", null))
        assertEquals("Discussion", Notices.subText("Discussion", " "))
        assertEquals("Mail · 3 nouveaux messages", Notices.subText("Mail", "3 nouveaux messages"))
        val n = Notices.style(context, NoticeKind.Chat, NotificationCompat.Builder(context, NoticeKind.Chat.channelId).setSmallIcon(android.R.drawable.ic_dialog_info), "Lea").build()
        assertEquals("Discussion · Lea", n.extras.getCharSequence(NotificationCompat.EXTRA_SUB_TEXT).toString())
        assertEquals(0xFF2563EB.toInt(), n.color)
        assertEquals(NotificationCompat.CATEGORY_MESSAGE, n.category)
        val mail = Notices.style(context, NoticeKind.Mail, NotificationCompat.Builder(context, NoticeKind.Mail.channelId).setSmallIcon(android.R.drawable.ic_dialog_info)).build()
        assertEquals("Mail", mail.extras.getCharSequence(NotificationCompat.EXTRA_SUB_TEXT).toString())
        assertEquals(NotificationCompat.CATEGORY_EMAIL, mail.category)
        assertEquals(NotificationCompat.CATEGORY_REMINDER, NoticeKind.Calendar.category)
    }
}
