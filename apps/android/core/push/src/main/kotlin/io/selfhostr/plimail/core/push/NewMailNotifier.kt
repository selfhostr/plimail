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

/**
 * New mail as Android notifications: one per pushed message, grouped by account under a summary, in the
 * "Nouveaux messages" channel. A tap opens the app on the message ([EXTRA_OPEN_MESSAGE_ID]).
 */
class NewMailNotifier(private val context: Context) {
    fun show(payload: NewMailPayload, preview: NotificationPreview = NotificationPreview.Full) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val manager = NotificationManagerCompat.from(context)
        ensureChannel()
        val notice = MailNotice.of(payload, preview)
        val res = context.resources
        val countTitle = if (notice.count == 1) {
            res.getString(R.string.push_new_message)
        } else {
            res.getQuantityString(R.plurals.push_new_messages, notice.count, notice.count)
        }
        val title = notice.sender ?: countTitle
        val group = "account:${payload.accountId}"
        val open = openIntent(payload.messageId)

        val message = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mail)
            .setContentTitle(title)
            .setContentText(notice.subject)
            .setSubText(if (notice.sender != null && notice.count > 1) countTitle else null)
            .setCategory(NotificationCompat.CATEGORY_EMAIL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(countTitle))
            .setGroup(group)
            .setAutoCancel(true)
            .setContentIntent(open)
            .addAction(
                0,
                res.getString(R.string.push_mark_read),
                markReadIntent(payload.messageId),
            )
            .addAction(
                0,
                res.getString(R.string.push_archive),
                archiveIntent(payload.messageId),
            )
            .apply { payload.unreadCount?.let(::setNumber) }
            .build()
        val summary = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mail)
            .setContentTitle(title)
            .setContentText(notice.subject)
            .setCategory(NotificationCompat.CATEGORY_EMAIL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(countTitle))
            .setGroup(group)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            manager.notify("mail:${payload.messageId}", ID_MESSAGE, message)
            manager.notify(group, ID_SUMMARY, summary)
        } catch (_: SecurityException) {
            // The permission was taken back between the check and here.
        }
    }

    /** On a locked screen: the count only, never the sender or the subject. */
    private fun publicVersion(countTitle: String) = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_mail)
        .setContentTitle(countTitle)
        .build()

    private fun openIntent(messageId: String): PendingIntent? {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
        launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        launch.putExtra(EXTRA_OPEN_MESSAGE_ID, messageId)
        return PendingIntent.getActivity(
            context,
            messageId.hashCode(),
            launch,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun markReadIntent(messageId: String): PendingIntent {
        val intent = Intent(context, MarkReadReceiver::class.java).putExtra(MarkReadReceiver.EXTRA_MESSAGE_ID, messageId)
        return PendingIntent.getBroadcast(
            context,
            messageId.hashCode(),
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun archiveIntent(messageId: String): PendingIntent {
        val intent = Intent(context, ArchiveReceiver::class.java).putExtra(ArchiveReceiver.EXTRA_MESSAGE_ID, messageId)
        return PendingIntent.getBroadcast(
            context,
            messageId.hashCode(),
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun ensureChannel() {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL_ID, context.getString(R.string.push_channel_new_mail), NotificationManager.IMPORTANCE_DEFAULT)
        channel.description = context.getString(R.string.push_channel_new_mail_description)
        // Creating it again only updates its name and description: the user's own settings of the channel stay.
        manager.createNotificationChannel(channel)
    }

    companion object {
        private const val CHANNEL_ID = "new_mail"
        private const val ID_MESSAGE = 1
        private const val ID_SUMMARY = 2

        /** The notification of one message (its summary stays: it goes with the group's last child). */
        fun cancel(manager: NotificationManagerCompat, messageId: String) = manager.cancel("mail:$messageId", ID_MESSAGE)
    }
}
