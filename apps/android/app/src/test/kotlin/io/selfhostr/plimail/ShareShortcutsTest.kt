package io.selfhostr.plimail

import android.app.Application
import android.content.pm.ShortcutManager
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.push.NotificationPreview
import io.selfhostr.plimail.feature.chat.RecentChat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ShareShortcutsTest {
    private val signedIn = AuthState.SignedIn(StoredSession("https://s.ch", "t", "d", "noe"))
    private val chats = listOf(RecentChat("c1", "Léa"), RecentChat("c2", "annonces"))

    @Test
    fun `names are given only signed in, without a code and with the content shown`() {
        assertEquals(ShortcutPlan.Publish(chats), shortcutPlan(signedIn, false, NotificationPreview.Full, chats))
        assertEquals(ShortcutPlan.Remove, shortcutPlan(signedIn, true, NotificationPreview.Full, chats))
        assertEquals(ShortcutPlan.Remove, shortcutPlan(signedIn, false, NotificationPreview.Hidden, chats))
        assertEquals(ShortcutPlan.Remove, shortcutPlan(AuthState.SignedOut, false, NotificationPreview.Full, chats))
        assertEquals(ShortcutPlan.Remove, shortcutPlan(signedIn, true, null, null))
        assertEquals(ShortcutPlan.Keep, shortcutPlan(signedIn, false, null, chats))
        assertEquals(ShortcutPlan.Keep, shortcutPlan(signedIn, false, NotificationPreview.Full, null))
        assertEquals(ShortcutPlan.Keep, shortcutPlan(AuthState.Unavailable, true, null, null))
    }

    @Test
    fun `published for the share sheet, then gone`() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val manager = context.getSystemService(ShortcutManager::class.java)
        ShareShortcuts.apply(context, ShortcutPlan.Publish(chats))
        assertEquals(setOf("c1", "c2"), manager.dynamicShortcuts.map { it.id }.toSet())
        assertTrue(manager.dynamicShortcuts.all { it.categories == setOf(ShareShortcuts.CATEGORY) })
        ShareShortcuts.apply(context, ShortcutPlan.Remove)
        assertTrue(manager.dynamicShortcuts.isEmpty())
        // Back after a new sign-in.
        ShareShortcuts.apply(context, ShortcutPlan.Publish(chats.take(1)))
        assertEquals(listOf("c1"), manager.dynamicShortcuts.map { it.id })
    }

    @Test
    fun `a conversation deleted or left is not proposed any more`() {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val manager = context.getSystemService(ShortcutManager::class.java)
        ShareShortcuts.apply(context, ShortcutPlan.Publish(chats))
        ShareShortcuts.forget(context, "c1")
        assertEquals(listOf("c2"), manager.dynamicShortcuts.map { it.id })
    }
}
