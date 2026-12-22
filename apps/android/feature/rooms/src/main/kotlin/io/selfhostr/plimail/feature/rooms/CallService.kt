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
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

/** Starts and stops [CallService] for the [CallManager]. */
@Singleton
internal class ServiceCallHost @Inject constructor(@ApplicationContext private val context: Context) : CallHost {
    override fun start() {
        ContextCompat.startForegroundService(context, Intent(context, CallService::class.java))
    }

    override fun stop() {
        context.stopService(Intent(context, CallService::class.java))
    }
}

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
            stop()
            return START_NOT_STICKY
        }
        enterForeground(state)
        if (watch == null) watch = scope.launch { follow() }
        return START_NOT_STICKY
    }

    private suspend fun follow() {
        manager.state.collect { state ->
            if (!state.active) {
                // A new call may already have started (leave A, join B): its service must not be stopped from under it.
                if (!manager.state.value.active) stop()
            } else {
                getSystemService(android.app.NotificationManager::class.java).notify(CallNotifications.CALL_ID, CallNotifications.call(this, state))
                proximity(state.route?.kind == RouteKind.Earpiece && !state.sharing && state.phase == CallPhase.Connected)
            }
        }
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
        } catch (e: SecurityException) {
            // The microphone type is refused when the app is not in the foreground: keep the call as playback.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && mic) {
                ServiceCompat.startForeground(this, CallNotifications.CALL_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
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
        releaseProximity()
        scope.cancel()
        super.onDestroy()
    }
}
