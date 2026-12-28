package io.selfhostr.plimail.feature.rooms

import android.Manifest
import android.annotation.SuppressLint
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

/** Starts and stops [CallService] for the [CallManager]. */
@Singleton
internal class ServiceCallHost @Inject constructor(@ApplicationContext private val context: Context) : CallHost {
    override fun start(): Boolean {
        CallService.pendingStarts.incrementAndGet()
        return try {
            ContextCompat.startForegroundService(context, Intent(context, CallService::class.java))
            true
        } catch (_: IllegalStateException) {
            // Android 12 and later: ForegroundServiceStartNotAllowedException, the app went to the background meanwhile.
            CallService.pendingStarts.decrementAndGet()
            false
        }
    }

    override fun stop() {
        // A service that was started for the foreground and has not entered it yet must not be stopped from outside
        // (it then fails to call startForeground in time and the app crashes): its onStartCommand sees the call is
        // over, enters the foreground and stops itself.
        if (CallService.inForeground && CallService.pendingStarts.get() == 0) context.stopService(Intent(context, CallService::class.java))
    }
}

/** Whether the app lets the call go on without its notification when the task is swiped away. */
internal fun leaveWhenTaskRemoved(notificationsAllowed: Boolean): Boolean = !notificationsAllowed

/**
 * The foreground service that keeps a call alive when its screen is left or the app goes to the background: type
 * microphone (mediaPlayback until the user lets the app record), an ongoing notification with mute and leave, and, on
 * the earpiece, the proximity sensor that turns the screen off at the ear. The call itself is [CallManager]'s; this only
 * keeps the process and shows it.
 */
@AndroidEntryPoint
internal class CallService : Service() {
    @Inject
    lateinit var manager: CallManager

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var watch: Job? = null
    private var proximity: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    internal companion object {
        /** The service is in the foreground (the app may stop it from outside), set and read on the main thread. */
        @Volatile
        var inForeground = false

        /** Starts asked of the system whose onStartCommand has not entered the foreground yet. */
        val pendingStarts = java.util.concurrent.atomic.AtomicInteger(0)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            CallNotifications.ACTION_MUTE -> manager.toggleMic()
            CallNotifications.ACTION_LEAVE -> manager.leave()
            CallNotifications.ACTION_STOP_SHARE -> manager.stopShare()
        }
        val state = manager.state.value
        if (!state.active) {
            // Started for a call that is already over (a late action): nothing to keep alive.
            enterForeground(state)
            if (intent?.action == null) pendingStarts.updateAndGet { (it - 1).coerceAtLeast(0) }
            if (pendingStarts.get() == 0) stop()
            return START_NOT_STICKY
        }
        enterForeground(state)
        if (intent?.action == null) pendingStarts.updateAndGet { (it - 1).coerceAtLeast(0) }
        if (watch == null) watch = scope.launch { follow() }
        return START_NOT_STICKY
    }

    private suspend fun follow() {
        scope.launch {
            manager.state.collect { state ->
                if (!state.active) {
                    // A new call may already have started (leave A, join B): its service must not be stopped from under it.
                    if (!manager.state.value.active && pendingStarts.get() == 0) stop()
                } else {
                    proximity(state.route?.kind == RouteKind.Earpiece && !state.sharing && state.phase == CallPhase.Connected)
                }
            }
        }
        // The notification only changes with what it shows, not with every snapshot of speakers.
        manager.state.filter { it.active }
            .map { notificationKey(it) to it }
            .distinctUntilChanged { a, b -> a.first == b.first }
            .collect { (_, state) ->
                getSystemService(android.app.NotificationManager::class.java).notify(CallNotifications.CALL_ID, CallNotifications.call(this, state))
            }
    }

    // The app was swiped away: with notifications refused the call has no visible sign, so it ends; with them allowed
    // the ongoing notification stays and so does the call.
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (leaveWhenTaskRemoved(NotificationManagerCompat.from(this).areNotificationsEnabled())) manager.leave()
        super.onTaskRemoved(rootIntent)
    }

    @SuppressLint("InlinedApi")
    private fun enterForeground(state: CallState) {
        val notification = CallNotifications.call(this, state)
        val mic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val type = when {
            Build.VERSION.SDK_INT < Build.VERSION_CODES.Q -> 0
            mic -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        }
        try {
            ServiceCompat.startForeground(this, CallNotifications.CALL_ID, notification, type)
            inForeground = true
        } catch (e: SecurityException) {
            // The microphone type is refused when the app is not in the foreground: keep the call as playback.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && mic) {
                ServiceCompat.startForeground(this, CallNotifications.CALL_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
                inForeground = true
            } else {
                throw e
            }
        }
    }

    // The screen goes off when the phone is at the ear on the earpiece, and only then.
    @SuppressLint("WakelockTimeout")
    private fun proximity(on: Boolean) {
        val power = getSystemService(PowerManager::class.java)
        if (on && proximity == null && power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
            proximity = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "plimail:call-proximity").also { it.acquire() }
        } else if (!on) {
            releaseProximity()
        }
    }

    private fun releaseProximity() {
        proximity?.takeIf { it.isHeld }?.release()
        proximity = null
    }

    private fun stop() {
        releaseProximity()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        inForeground = false
        releaseProximity()
        scope.cancel()
        super.onDestroy()
    }
}
