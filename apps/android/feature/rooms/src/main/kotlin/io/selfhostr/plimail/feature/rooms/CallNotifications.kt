package io.selfhostr.plimail.feature.rooms

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/** The intent extra that opens the call screen: the notification of the call, and the compact bar, set it. */
const val EXTRA_OPEN_CALL = "io.selfhostr.plimail.OPEN_CALL"

/** The two ongoing notifications of a call: the call itself (microphone) and the shared screen (mediaProjection). */
/** What the ongoing notification shows: it is only posted again when one of these changes, not on every snapshot. */
internal fun notificationKey(s: CallState): List<Any?> = listOf(s.roomName, s.phase, s.micMuted, s.micAllowed)

internal object CallNotifications {
    const val CHANNEL = "voice_rooms"
    const val CALL_ID = 7410

    const val ACTION_MUTE = "io.selfhostr.plimail.rooms.MUTE"
    const val ACTION_LEAVE = "io.selfhostr.plimail.rooms.LEAVE"
    const val ACTION_STOP_SHARE = "io.selfhostr.plimail.rooms.STOP_SHARE"

    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) != null) return
        val channel = NotificationChannel(CHANNEL, context.getString(R.string.rooms_channel), NotificationManager.IMPORTANCE_LOW).apply {
            description = context.getString(R.string.rooms_channel_description)
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun open(context: Context): PendingIntent {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
        launch.putExtra(EXTRA_OPEN_CALL, true).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun action(context: Context, action: String, code: Int): PendingIntent =
        PendingIntent.getService(
            context,
            code,
            Intent(context, CallService::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    fun call(context: Context, state: CallState): Notification {
        ensureChannel(context)
        val status = context.getString(
            when {
                state.phase == CallPhase.Reconnecting -> R.string.rooms_state_reconnecting
                state.phase == CallPhase.Joining -> R.string.rooms_state_joining
                state.micMuted -> R.string.rooms_notification_muted
                else -> R.string.rooms_notification_live
            },
        )
        val builder = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setContentTitle(state.roomName.ifBlank { context.getString(R.string.rooms_title) })
            .setContentText(status)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open(context))
            .setColor(ContextCompat.getColor(context, R.color.rooms_notification))
        if (state.micAllowed) {
            builder.addAction(
                0,
                context.getString(if (state.micMuted) R.string.rooms_unmute else R.string.rooms_mute),
                action(context, ACTION_MUTE, 1),
            )
        }
        builder.addAction(0, context.getString(R.string.rooms_leave), action(context, ACTION_LEAVE, 2))
        return builder.build()
    }

    /** What the system's screen-capture service shows while the phone's screen is shared. */
    fun share(context: Context): Notification {
        ensureChannel(context)
        return NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setContentTitle(context.getString(R.string.rooms_share_notification))
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(open(context))
            .addAction(0, context.getString(R.string.rooms_stop_share), action(context, ACTION_STOP_SHARE, 3))
            .build()
    }
}
