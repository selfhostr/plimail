package io.selfhostr.plimail.core.push

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import io.selfhostr.plimail.core.ui.TimeFormatStore
import java.time.ZoneId

/**
 * A pushed reminder as a notification, in the « Rappels d'agenda » channel (high importance, the channel of the
 * reminders the phone sets itself). A tap opens the Agenda on the event.
 */
class ReminderPushNotifier(private val context: Context) {
    fun show(payload: CalendarReminderPayload) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val res = context.resources
        val notice = ReminderNotice.of(
            payload,
            zone = ZoneId.systemDefault(),
            untitled = res.getString(R.string.push_reminder_untitled),
            allDayLabel = res.getString(R.string.push_reminder_all_day),
            h24 = TimeFormatStore.uses24Hour(context),
        )
        ensureChannel()
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle(notice.title)
            .setContentText(notice.text)
            .setWhen(notice.whenMillis)
            .setShowWhen(true)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_stat_reminder)
                    .setContentTitle(res.getString(R.string.push_reminder_public))
                    .build(),
            )
            // The phone's own alarm of the same reminder may have rung already: replaced without a second sound.
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(openIntent(notice))
            .build()
        try {
            NotificationManagerCompat.from(context).notify(notice.tag, notice.id, notification)
        } catch (_: SecurityException) {
            // The permission was taken back between the check and here.
        }
    }

    private fun openIntent(notice: ReminderNotice): PendingIntent? {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
        launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        launch.putExtra(EXTRA_OPEN_EVENT_ID, notice.eventId)
        launch.putExtra(EXTRA_OPEN_EVENT_RECURRENCE_ID, notice.recurrenceId)
        launch.putExtra(EXTRA_OPEN_EVENT_START, notice.start)
        return PendingIntent.getActivity(
            context,
            notice.tag.hashCode(),
            launch,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun ensureChannel() {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL_ID, context.getString(R.string.push_reminder_channel), NotificationManager.IMPORTANCE_HIGH)
        channel.description = context.getString(R.string.push_reminder_channel_description)
        manager.createNotificationChannel(channel)
    }

    private companion object {
        /** The channel of feature:agenda's `ReminderNotifier`: one « Rappels d'agenda » for both. */
        const val CHANNEL_ID = "agenda_reminders"
    }
}
