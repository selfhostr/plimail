package io.selfhostr.plimail.feature.rooms

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** What the foreground service of a call shows and how the app starts and stops it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CallServiceTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun state(micMuted: Boolean = false, micAllowed: Boolean = true, phase: CallPhase = CallPhase.Connected) =
        CallState(phase = phase, roomId = "r1", roomName = "Atelier", micMuted = micMuted, micAllowed = micAllowed)

    private fun Notification.titles() = actions.map { it.title.toString() }

    @Test
    fun `the notification of a call is ongoing, private, and has mute and leave`() {
        val n = CallNotifications.call(context, state())
        assertEquals("Atelier", n.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Appel en cours", n.extras.getString(Notification.EXTRA_TEXT))
        assertTrue(n.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertEquals(Notification.VISIBILITY_PRIVATE, n.visibility)
        assertEquals(listOf("Couper le micro", "Quitter le salon"), n.titles())
    }

    @Test
    fun `a muted microphone offers to open it, and says so`() {
        val n = CallNotifications.call(context, state(micMuted = true))
        assertEquals("Appel en cours, micro coupé", n.extras.getString(Notification.EXTRA_TEXT))
        assertEquals(listOf("Réactiver le micro", "Quitter le salon"), n.titles())
    }

    @Test
    fun `listening only has no microphone button, and reconnecting says so`() {
        val n = CallNotifications.call(context, state(micAllowed = false, phase = CallPhase.Reconnecting))
        assertEquals(listOf("Quitter le salon"), n.titles())
        assertEquals("Reconnexion…", n.extras.getString(Notification.EXTRA_TEXT))
    }

    @Test
    fun `a tap opens the call by the app's own entry`() {
        for (n in listOf(CallNotifications.call(context, state()), CallNotifications.share(context))) {
            val tap = shadowOf(n.contentIntent).savedIntent
            assertTrue(io.selfhostr.plimail.core.ui.OwnEntry.isOwn(tap))
            assertTrue(tap.getBooleanExtra(EXTRA_OPEN_CALL, false))
        }
    }

    @Test
    fun `the buttons start the service with their action`() {
        val n = CallNotifications.call(context, state())
        val mute = shadowOf(n.actions[0].actionIntent).savedIntent
        val leave = shadowOf(n.actions[1].actionIntent).savedIntent
        assertEquals(CallNotifications.ACTION_MUTE, mute.action)
        assertEquals(CallNotifications.ACTION_LEAVE, leave.action)
        assertEquals(CallService::class.java.name, leave.component!!.className)
        assertTrue(shadowOf(n.actions[0].actionIntent).isService)
    }

    @Test
    fun `tapping the notification opens the app on the call`() {
        val open = CallNotifications.call(context, state()).contentIntent
        assertNotNull(open)
        assertTrue(shadowOf(open).isActivity)
    }

    @Test
    fun `the shared screen has its own notification with a way to stop it`() {
        val n = CallNotifications.share(context)
        assertEquals("Votre écran est partagé", n.extras.getString(Notification.EXTRA_TITLE))
        assertEquals(listOf("Arrêter le partage"), n.titles())
        assertEquals(CallNotifications.ACTION_STOP_SHARE, shadowOf(n.actions[0].actionIntent).savedIntent.action)
    }

    @Test
    fun `the channel is quiet`() {
        CallNotifications.ensureChannel(context)
        val channel = context.getSystemService(NotificationManager::class.java).getNotificationChannel(CallNotifications.CHANNEL)
        assertNotNull(channel)
        assertEquals(NotificationManager.IMPORTANCE_LOW, channel.importance)
    }

    @Test
    fun `the app starts and stops the service of the call`() {
        val host = ServiceCallHost(context)
        CallService.pendingStarts.set(0)
        host.start()
        assertEquals(1, CallService.pendingStarts.get())
        val started = shadowOf(context as android.app.Application).nextStartedService
        assertEquals(CallService::class.java.name, started.component!!.className)
        // Not in the foreground yet: stopping from outside would make its startForeground come too late.
        host.stop()
        assertNull(shadowOf(context).nextStoppedService)
        CallService.inForeground = true
        // A start of the next call is still waiting to enter the foreground: no stop from outside either.
        host.stop()
        assertNull(shadowOf(context).nextStoppedService)
        CallService.pendingStarts.set(0)
        host.stop()
        CallService.inForeground = false
        val stopped = shadowOf(context).nextStoppedService
        assertEquals(CallService::class.java.name, stopped.component!!.className)
        assertNull(shadowOf(context).nextStartedService)
    }

    @Test
    fun `a start the system refuses from the background is not a crash and leaves nothing pending`() {
        CallService.pendingStarts.set(0)
        val refusing = object : android.content.ContextWrapper(context) {
            override fun startForegroundService(service: android.content.Intent?) =
                throw android.app.ForegroundServiceStartNotAllowedException("startForegroundService() not allowed due to mAllowStartForeground false")
        }
        assertFalse(ServiceCallHost(refusing).start())
        assertEquals(0, CallService.pendingStarts.get())
    }

    @Test
    fun `the permissions the call asks for are the ones the manifest declares`() {
        val declared = context.packageManager.getPackageInfo(context.packageName, android.content.pm.PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty().toSet()
        for (p in listOf(
            "RECORD_AUDIO", "POST_NOTIFICATIONS", "BLUETOOTH_CONNECT", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_MICROPHONE",
            "FOREGROUND_SERVICE_MEDIA_PROJECTION",
        )) {
            assertTrue("$p is declared", "android.permission.$p" in declared)
        }
    }

    @Test
    fun `nothing is asked twice`() {
        // None of the three is held in a fresh test app: all three are asked, in one go, on the Android versions that have them.
        val missing = missingCallPermissions(context).toSet()
        assertTrue(android.Manifest.permission.RECORD_AUDIO in missing)
        assertTrue(android.Manifest.permission.POST_NOTIFICATIONS in missing)
        assertTrue(android.Manifest.permission.BLUETOOTH_CONNECT in missing)
        shadowOf(context as android.app.Application).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        assertTrue(android.Manifest.permission.RECORD_AUDIO !in missingCallPermissions(context))
    }
}
