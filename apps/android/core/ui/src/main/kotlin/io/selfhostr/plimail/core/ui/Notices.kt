package io.selfhostr.plimail.core.ui

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.annotation.ColorInt
import androidx.annotation.DrawableRes
import androidx.annotation.RawRes
import androidx.annotation.StringRes
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The three kinds of notification of the app, told apart at a glance and by ear: each has its own channel (with its
 * own sound and vibration), colour, group and name in words. Mail, chat and calendar notifications are built in
 * different modules, so the one shared place is here.
 *
 * Android freezes the sound of a channel once it exists, so the channels with a sound have new ids; [legacyChannelId]
 * is the channel the user may have set up before, see [Notices.ensureChannel].
 */
enum class NoticeKind(
    val channelId: String,
    val legacyChannelId: String,
    val importance: Int,
    @param:RawRes val sound: Int,
    val vibration: LongArray,
    /** The status bar and header colour; null keeps the app's own look. */
    @param:ColorInt val color: Int?,
    /** The key of the notification group of the kind; null when the notifier groups by itself (mail, by account). */
    val group: String?,
    @param:StringRes val label: Int,
    @param:StringRes val channelName: Int,
    @param:StringRes val channelDescription: Int,
    val category: String,
) {
    Mail(
        channelId = "new_mail_v2",
        legacyChannelId = "new_mail",
        importance = NotificationManager.IMPORTANCE_DEFAULT,
        sound = R.raw.notify_mail,
        vibration = longArrayOf(0, 120),
        color = null,
        group = null,
        label = R.string.notice_kind_mail,
        channelName = R.string.notice_channel_mail,
        channelDescription = R.string.notice_channel_mail_description,
        category = NotificationCompat.CATEGORY_EMAIL,
    ),
    Chat(
        channelId = "chat_messages_v2",
        legacyChannelId = "chat_messages",
        importance = NotificationManager.IMPORTANCE_HIGH,
        sound = R.raw.notify_chat,
        vibration = longArrayOf(0, 80, 70, 80),
        color = 0xFF2563EB.toInt(),
        group = "io.selfhostr.plimail.group.CHAT",
        label = R.string.notice_kind_chat,
        channelName = R.string.notice_channel_chat,
        channelDescription = R.string.notice_channel_chat_description,
        category = NotificationCompat.CATEGORY_MESSAGE,
    ),
    Calendar(
        channelId = "agenda_reminders_v2",
        legacyChannelId = "agenda_reminders",
        importance = NotificationManager.IMPORTANCE_HIGH,
        sound = R.raw.notify_calendar,
        vibration = longArrayOf(0, 220, 120, 220, 120, 400),
        color = 0xFFC2410C.toInt(),
        group = "io.selfhostr.plimail.group.AGENDA",
        label = R.string.notice_kind_calendar,
        channelName = R.string.notice_channel_calendar,
        channelDescription = R.string.notice_channel_calendar_description,
        category = NotificationCompat.CATEGORY_REMINDER,
    ),
}

/** What a new channel takes over from the one it replaces: the user's own choices, else the kind's defaults. */
data class ChannelSettings(
    val importance: Int,
    val sound: Uri?,
    val vibrate: Boolean,
    val vibrationPattern: LongArray?,
    val lockscreenVisibility: Int,
)

object Notices {
    /** The sound of a channel nobody touched: the system's own default. */
    private val SystemDefaultSound: Uri = Settings.System.DEFAULT_NOTIFICATION_URI

    /**
     * By name, never by number: Android keeps the uri of a channel for good, and a resource's number changes from one
     * build of the app to the next.
     */
    fun soundUri(context: Context, kind: NoticeKind): Uri =
        Uri.parse("android.resource://${context.packageName}/raw/${context.resources.getResourceEntryName(kind.sound)}")

    /**
     * What the channel of [kind] starts with, given the [old] channel it replaces (null when there was none):
     * its importance goes over as it is (blocked stays blocked, a quieter level stays quieter); its sound and
     * vibration go over only when the user changed them (a silenced sound, another tone, a vibration turned on),
     * otherwise the kind's own sound and vibration apply.
     */
    fun settingsFor(kind: NoticeKind, soundUri: Uri, old: NotificationChannel?): ChannelSettings {
        if (old == null) {
            return ChannelSettings(kind.importance, soundUri, true, kind.vibration, NotificationCompat.VISIBILITY_PRIVATE)
        }
        val ownSound = old.sound != SystemDefaultSound
        val ownVibration = old.shouldVibrate() || old.vibrationPattern != null
        return ChannelSettings(
            importance = old.importance,
            sound = if (ownSound) old.sound else soundUri,
            vibrate = if (ownVibration) old.shouldVibrate() else true,
            vibrationPattern = if (ownVibration) old.vibrationPattern else kind.vibration,
            lockscreenVisibility = old.lockscreenVisibility,
        )
    }

    /**
     * Makes sure the channel of [kind] exists. The first time, the channel with the new id is created with the
     * settings the user had chosen on the old one ([settingsFor]) and the old one is deleted. An existing channel
     * is left alone (creating it again only renames it): its settings are the user's.
     */
    fun ensureChannel(context: Context, kind: NoticeKind) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val old = manager.getNotificationChannel(kind.legacyChannelId)
        val existing = manager.getNotificationChannel(kind.channelId)
        if (existing == null) {
            val settings = settingsFor(kind, soundUri(context, kind), old)
            val channel = NotificationChannel(kind.channelId, context.getString(kind.channelName), settings.importance)
            channel.description = context.getString(kind.channelDescription)
            channel.setSound(
                settings.sound,
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            channel.enableVibration(settings.vibrate)
            if (settings.vibrate) channel.vibrationPattern = settings.vibrationPattern
            channel.lockscreenVisibility = settings.lockscreenVisibility
            manager.createNotificationChannel(channel)
        } else {
            // Its own importance: Android lowers a channel the user never touched to the one given here.
            manager.createNotificationChannel(
                NotificationChannel(kind.channelId, context.getString(kind.channelName), existing.importance)
                    .also { it.description = context.getString(kind.channelDescription) },
            )
        }
        if (old != null) manager.deleteNotificationChannel(kind.legacyChannelId)
    }

    /** The colour of the kind, and the kind in words next to the app's name; [detail] follows it ("Discussion · Léa"). */
    fun style(context: Context, kind: NoticeKind, builder: NotificationCompat.Builder, detail: String? = null): NotificationCompat.Builder {
        kind.color?.let { builder.setColor(it) }
        builder.setCategory(kind.category)
        builder.setSubText(subText(context.getString(kind.label), detail))
        return builder
    }

    /** "Discussion", or "Discussion · Léa": the kind always leads, so it shows even when the details are hidden. */
    fun subText(label: String, detail: String?): String = if (detail.isNullOrBlank()) label else "$label · $detail"

    /**
     * The summary of the group of [kind] (chat, calendar): without it the notifications of the kind would fall into
     * the app's automatic group. It carries the kind's name only, never a sender or a text. Android removes it with
     * the last notification of the group.
     */
    fun postSummary(context: Context, kind: NoticeKind, @DrawableRes icon: Int) {
        val group = kind.group ?: return
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val builder = NotificationCompat.Builder(context, kind.channelId)
            .setSmallIcon(icon)
            .setContentTitle(context.getString(kind.label))
            .setSubText(context.getString(kind.label))
            .setCategory(kind.category)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setGroup(group)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
        kind.color?.let { builder.setColor(it) }
        val summary = builder.build()
        try {
            NotificationManagerCompat.from(context).notify(summaryTag(kind), SUMMARY_ID, summary)
        } catch (_: SecurityException) {
            // The permission was taken back between the check and here.
        }
    }

    /**
     * Takes a notification of [kind] off, and the summary of its group with the last one: Android leaves a summary the
     * app posted on screen, alone, when the app itself removes what it grouped.
     */
    fun cancel(context: Context, kind: NoticeKind, tag: String, id: Int) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.cancel(tag, id)
        val group = kind.group ?: return
        // The removal is not immediate: the one just taken off may still be listed.
        val left = manager.activeNotifications.any {
            it.notification.group == group && it.tag != summaryTag(kind) && !(it.tag == tag && it.id == id)
        }
        if (!left) manager.cancel(summaryTag(kind), SUMMARY_ID)
    }

    /**
     * The same for a group the notification itself names (mail groups by account, so the kind has no fixed group): the
     * group is read from the notification on screen, and [summary] says where that group's summary sits. A summary the
     * app posted stays on screen alone when its last child is removed by the app.
     */
    fun cancelGrouped(context: Context, tag: String, id: Int, summary: (group: String) -> Pair<String, Int>) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val group = manager.activeNotifications.firstOrNull { it.tag == tag && it.id == id }?.notification?.group
        manager.cancel(tag, id)
        if (group == null) return
        val (summaryTag, summaryId) = summary(group)
        val left = manager.activeNotifications.any {
            it.notification.group == group && !(it.tag == summaryTag && it.id == summaryId) && !(it.tag == tag && it.id == id)
        }
        if (!left) manager.cancel(summaryTag, summaryId)
    }

    private fun summaryTag(kind: NoticeKind) = "summary:${kind.name}"

    private const val SUMMARY_ID = 3
}
