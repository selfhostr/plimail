package io.selfhostr.plimail.feature.chat

import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.network.PictureCache
import io.selfhostr.plimail.core.ui.ChatFocus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ChatLeftoversTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()

    @Test
    fun aDeletedConversationLosesItsNotificationItsDraftAndItsFiles() {
        val manager = context.getSystemService(NotificationManager::class.java)
        listOf(DM, TEAM).forEach {
            manager.notify(ChatFocus.notificationTag(it), ChatFocus.NOTIFICATION_ID, Notification.Builder(context, "c").setSmallIcon(android.R.drawable.ic_menu_more).build())
        }
        val forgotten = CopyOnWriteArrayList<String>()
        val media = object : ChatMedia by NoMedia {
            override fun forget(conversationId: String) { forgotten += conversationId }
        }
        val recents = RecentChats()
        val scope = CoroutineScope(Job() + Dispatchers.Unconfined)
        ChatLeftovers(context, recents, media, PictureCache(File(context.cacheDir, "p"))).follow(scope)
        ChatCarriedDrafts.carry(DM, "bonjour")

        recents.forget(DM)
        val end = System.currentTimeMillis() + 5_000
        while (forgotten.isEmpty() && System.currentTimeMillis() < end) Thread.sleep(10)

        assertEquals(listOf(DM), forgotten.toList())
        assertEquals(listOf(ChatFocus.notificationTag(TEAM)), shadowOf(manager).let { manager.activeNotifications.map { n -> n.tag } })
        assertNull(ChatCarriedDrafts.take(DM))
        scope.cancel()
    }
}
