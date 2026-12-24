package io.selfhostr.plimail.core.push

import android.Manifest
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import io.selfhostr.plimail.core.ui.NoticeKind
import io.selfhostr.plimail.core.ui.Notices

/**
 * New mail as Android notifications: one per pushed message, grouped by account under a summary, in the
 * "Nouveaux messages" channel. A tap opens the app on the message ([EXTRA_OPEN_MESSAGE_ID]).
 */
class NewMailNotifier(private val context: Context) {
    /** Asks for the phone to be unlocked, as on iOS: the app's own PIN does not guard the lock screen ([phoneLocked] before Android 12). */
    private fun unlocked(title: String, intent: PendingIntent): NotificationCompat.Action =
        NotificationCompat.Action.Builder(0, title, intent).setAuthenticationRequired(true).build()

    fun show(payload: NewMailPayload, preview: NotificationPreview = NotificationPreview.Full) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val manager = NotificationManagerCompat.from(context)
        Notices.ensureChannel(context, NoticeKind.Mail)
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

        val message = styled(
            NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setContentTitle(title)
                .setContentText(notice.subject),
            // The kind leads ("Mail"), the count follows when the title is the sender's.
            detail = if (notice.sender != null && notice.count > 1) countTitle else null,
        )
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(countTitle))
            .setGroup(group)
            .setAutoCancel(true)
            .setContentIntent(open)
            .addAction(unlocked(res.getString(R.string.push_mark_read), markReadIntent(payload.messageId)))
            .addAction(unlocked(res.getString(R.string.push_archive), archiveIntent(payload.messageId)))
            .apply { payload.unreadCount?.let(::setNumber) }
            .build()
        val summary = styled(
            NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setContentTitle(title)
                .setContentText(notice.subject),
        )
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
    private fun publicVersion(countTitle: String) = styled(
        NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_mail)
            .setContentTitle(countTitle),
    ).build()

    private fun styled(builder: NotificationCompat.Builder, detail: String? = null) =
        Notices.style(context, NoticeKind.Mail, builder, detail)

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

    companion object {
        private val CHANNEL_ID = NoticeKind.Mail.channelId
        private const val ID_MESSAGE = 1
        private const val ID_SUMMARY = 2

        /** The notification of one message, and its account's summary with the last one (Android leaves a lone summary on screen). */
        fun cancel(context: Context, messageId: String) =
            Notices.cancelGrouped(context, "mail:$messageId", ID_MESSAGE) { group -> group to ID_SUMMARY }
    }
}
