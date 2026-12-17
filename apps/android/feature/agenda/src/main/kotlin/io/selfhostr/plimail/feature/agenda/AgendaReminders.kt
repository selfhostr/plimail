package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.ui.TimeFormatStore
import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.net.toUri
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.qualifiers.ApplicationContext
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.DueReminder
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import javax.inject.Inject
import javax.inject.Singleton

/**
 * The reminders of the events as local notifications: the server says which are due in the next days
 * (`calendar.dueReminders`, as the web polls it), the phone sets one alarm for each. Asked again after every
 * change in the agenda, every few hours by an alarm of its own, and after a restart of the phone.
 */
fun interface ReminderScheduler {
    fun reschedule()
}

/** How far ahead the alarms are set, and how often the list is read again. */
internal const val ReminderWindowHours = 72L
internal const val ReminderRefreshHours = 6L

/** What to change in the alarms set: the keys no longer due, and the reminders to set (new or moved). */
data class AlarmPlan(val cancel: Set<String>, val set: List<DueReminder>)

/**
 * The alarms to cancel and to set, from the ones set before ([previous]: key to instant) and the reminders due
 * now. A reminder already past at [now] is not set (the server lists the last minute too).
 */
fun planAlarms(previous: Map<String, String>, due: List<DueReminder>, now: Instant): AlarmPlan {
    val future = due.filter { Instant.parse(it.at).isAfter(now) }.distinctBy { it.key }
    val keys = future.map { it.key }.toSet()
    return AlarmPlan(
        cancel = previous.keys - keys,
        set = future.filter { previous[it.key] != it.at },
    )
}

@Singleton
class AlarmReminderScheduler @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: CalendarApi,
    private val clock: AgendaClock,
) : ReminderScheduler {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()
    private val prefs get() = context.getSharedPreferences("agenda_reminders", Context.MODE_PRIVATE)

    override fun reschedule() {
        scope.launch { sync() }
    }

    /** Reads the reminders due and sets the alarms; false when the server could not be read (nothing changes). */
    suspend fun sync(): Boolean = mutex.withLock {
        val now = clock.now()
        val due = try {
            api.calendarDueReminders(
                from = now.toInstant().toString(),
                to = now.plusHours(ReminderWindowHours).toInstant().toString(),
                tz = now.zone.id,
            ).bodyOrThrow().reminders
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            scheduleRefresh(now)
            return false
        }
        val previous = prefs.all.mapNotNull { (k, v) -> (v as? String)?.let { k to it } }.toMap()
        val plan = planAlarms(previous, due, now.toInstant())
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return false
        val set = mutableMapOf<String, String>()
        plan.cancel.forEach { key -> alarms.cancel(ReminderReceiver.showIntent(context, key, null)) }
        plan.set.forEach { reminder ->
            val at = Instant.parse(reminder.at).toEpochMilli()
            val intent = ReminderReceiver.showIntent(context, reminder.key, reminder)
            val exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()
            try {
                if (exact) {
                    alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
                } else {
                    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
                }
            } catch (_: SecurityException) {
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
            }
            set[reminder.key] = reminder.at
        }
        prefs.edit {
            plan.cancel.forEach { remove(it) }
            set.forEach { (key, at) -> putString(key, at) }
        }
        scheduleRefresh(now)
        true
    }

    /** The next reading of the list, inexact: a few hours from now. */
    private fun scheduleRefresh(now: ZonedDateTime) {
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        val at = now.plusHours(ReminderRefreshHours).toInstant().toEpochMilli()
        alarms.set(AlarmManager.RTC, at, ReminderReceiver.refreshIntent(context))
    }
}

/** The alarm of a reminder (shows it), of the next reading of the list, or the phone restarting (reads it). */
@AndroidEntryPoint
class ReminderReceiver : BroadcastReceiver() {
    @Inject
    lateinit var scheduler: AlarmReminderScheduler

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_SHOW -> ReminderNotifier(context).show(intent)
            ACTION_REFRESH, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIMEZONE_CHANGED -> {
                val pending = goAsync()
                scope.launch {
                    try {
                        scheduler.sync()
                    } finally {
                        pending.finish()
                    }
                }
            }
        }
    }

    companion object {
        internal const val ACTION_SHOW = "io.selfhostr.plimail.agenda.action.SHOW_REMINDER"
        internal const val ACTION_REFRESH = "io.selfhostr.plimail.agenda.action.REFRESH_REMINDERS"
        internal const val EXTRA_KEY = "key"
        internal const val EXTRA_SUMMARY = "summary"
        internal const val EXTRA_LOCATION = "location"
        internal const val EXTRA_START = "start"
        internal const val EXTRA_ALL_DAY = "allDay"
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        /** The same key always gives the same PendingIntent, so an alarm can be moved or cancelled. */
        internal fun showIntent(context: Context, key: String, reminder: DueReminder?): PendingIntent {
            val intent = Intent(context, ReminderReceiver::class.java).setAction(ACTION_SHOW).setData("plimail-reminder:${android.net.Uri.encode(key)}".toUri())
            if (reminder != null) {
                intent.putExtra(EXTRA_KEY, reminder.key)
                    .putExtra(EXTRA_SUMMARY, reminder.summary)
                    .putExtra(EXTRA_LOCATION, reminder.location)
                    .putExtra(EXTRA_START, reminder.start)
                    .putExtra(EXTRA_ALL_DAY, reminder.allDay)
            }
            return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }

        internal fun refreshIntent(context: Context): PendingIntent = PendingIntent.getBroadcast(
            context,
            0,
            Intent(context, ReminderReceiver::class.java).setAction(ACTION_REFRESH),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }
}

/** "Point hebdo", "Aujourd'hui 09:00 · Visio": one notification per reminder, in the "Rappels d'agenda" channel. */
internal class ReminderNotifier(private val context: Context) {
    fun show(intent: Intent) {
        val key = intent.getStringExtra(ReminderReceiver.EXTRA_KEY) ?: return
        context.getSharedPreferences("agenda_reminders", Context.MODE_PRIVATE).edit { remove(key) }
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val res = context.resources
        val summary = intent.getStringExtra(ReminderReceiver.EXTRA_SUMMARY)?.takeIf { it.isNotBlank() } ?: res.getString(R.string.event_untitled)
        val text = whenText(
            start = intent.getStringExtra(ReminderReceiver.EXTRA_START) ?: return,
            allDay = intent.getBooleanExtra(ReminderReceiver.EXTRA_ALL_DAY, false),
            location = intent.getStringExtra(ReminderReceiver.EXTRA_LOCATION),
            zone = ZoneId.systemDefault(),
            today = LocalDate.now(),
            todayLabel = res.getString(R.string.reminder_notification_today),
            tomorrowLabel = res.getString(R.string.reminder_notification_tomorrow),
            allDayLabel = res.getString(R.string.agenda_all_day),
            h24 = TimeFormatStore.uses24Hour(context),
        )
        ensureChannel()
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            it.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            PendingIntent.getActivity(context, key.hashCode(), it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_event)
            .setContentTitle(summary)
            .setContentText(text)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_stat_event)
                    .setContentTitle(res.getString(R.string.reminder_notification_public))
                    .build(),
            )
            // The same reminder pushed by the instance (core:push) has this tag too: replaced without a second sound.
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            NotificationManagerCompat.from(context).notify("reminder:$key", 1, notification)
        } catch (_: SecurityException) {
            // The permission was taken back between the check and here.
        }
    }

    private fun ensureChannel() {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL_ID, context.getString(R.string.reminder_channel), NotificationManager.IMPORTANCE_HIGH)
        channel.description = context.getString(R.string.reminder_channel_description)
        manager.createNotificationChannel(channel)
    }

    companion object {
        private const val CHANNEL_ID = "agenda_reminders"

        /** "Aujourd'hui 09:00 · Visio", "Demain · Toute la journée", "Lundi 7 décembre 14:00". */
        fun whenText(
            start: String,
            allDay: Boolean,
            location: String?,
            zone: ZoneId,
            today: LocalDate,
            todayLabel: String,
            tomorrowLabel: String,
            allDayLabel: String,
            h24: Boolean = true,
        ): String {
            val day: LocalDate
            val time: String
            if (allDay) {
                day = LocalDate.parse(start.take(10))
                time = allDayLabel
            } else {
                val s = Instant.parse(start).atZone(zone)
                day = s.toLocalDate()
                time = formatTime(s.toLocalTime(), h24)
            }
            val dayText = when (day) {
                today -> todayLabel
                today.plusDays(1) -> tomorrowLabel
                else -> dayTitle(day, today)
            }
            val head = if (allDay) "$dayText · $time" else "$dayText $time"
            return location?.takeIf { it.isNotBlank() }?.let { "$head · $it" } ?: head
        }
    }
}
