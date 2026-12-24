package io.selfhostr.plimail.feature.agenda

import io.selfhostr.plimail.core.ui.NoticeKind
import io.selfhostr.plimail.core.ui.Notices
import io.selfhostr.plimail.core.ui.TimeFormatStore
import io.selfhostr.plimail.core.ui.keepFairly
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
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
import io.selfhostr.plimail.core.push.PushRegistrar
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

/** The alarms set at once: Android refuses the 501st of an app with an exception, and the rest of the app has its own. */
internal const val MaxReminderAlarms = 100

/** Sooner than this the list is not read again, whatever is left to plan. */
internal const val ReminderRefreshFloorMinutes = 15L

/** What an alarm keeps of a summary or a place: the system holds it, and a notification shows no more. */
private const val MaxReminderText = 300

/**
 * What to change in the alarms set: the keys no longer due (or not planned yet), the reminders to set (new or moved), and
 * [until], the first reminder left out for now: the list is read again before it.
 */
data class AlarmPlan(val cancel: Set<String>, val set: List<DueReminder>, val until: Instant? = null)

/**
 * The alarms to cancel and to set, from the ones set before ([previous]: key to instant) and the reminders due
 * now. A reminder already past at [now] is not set (the server lists the last minute too). Of too many, the nearest ones
 * of every event ([MaxReminderAlarms]).
 */
fun planAlarms(previous: Map<String, String>, due: List<DueReminder>, now: Instant): AlarmPlan {
    val future = due.mapNotNull { r -> runCatching { Instant.parse(r.at) }.getOrNull()?.takeIf { it.isAfter(now) }?.let { r to it } }
        .distinctBy { it.first.key }.sortedBy { it.second }
    val planned = future.keepFairly(MaxReminderAlarms, series = { it.first.eventId })
    val keys = planned.mapTo(HashSet()) { it.first.key }
    val left = future.filter { it.first.key !in keys }
    return AlarmPlan(
        // Those left out may have an alarm all the same, set by a version that did not count them nor remember them.
        cancel = previous.keys - keys + left.take(MaxLeftCancelled).map { it.first.key },
        set = planned.map { it.first }.filter { previous[it.key] != it.at },
        until = left.firstOrNull()?.second,
    )
}

/** Android never held more alarms than this for the app. */
private const val MaxLeftCancelled = 500

/** When the list is read again: in a few hours, or a little before the first reminder that has no alarm yet. */
internal fun refreshAt(now: Instant, until: Instant?): Instant {
    val usual = now.plusSeconds(ReminderRefreshHours * 3600)
    val floor = ReminderRefreshFloorMinutes * 60
    if (until == null) return usual
    return minOf(usual, maxOf(until.minusSeconds(floor), now.plusSeconds(floor)))
}

@Singleton
class AlarmReminderScheduler @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: CalendarApi,
    private val clock: AgendaClock,
) : ReminderScheduler {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()
    private val prefs get() = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Held while the alarms change, never while the server answers. */
    private val alarmsLock = Any()

    /** Moves on at each [forget]: an answer to the one who left sets no alarm. */
    private var turn = 0

    override fun reschedule() {
        scope.launch { sync() }
    }

    /** The phone started again, or the app was replaced: the alarms may be gone, all are set again by the next [sync]. */
    fun alarmsLost(): Unit = synchronized(alarmsLock) {
        prefs.edit { known().keys.forEach { putString(it, "") } }
    }

    /** Reads the reminders due and sets the alarms; false when the server could not be read (nothing changes). */
    suspend fun sync(): Boolean = mutex.withLock {
        val now = clock.now()
        val asked = synchronized(alarmsLock) { turn }
        val due = try {
            api.calendarDueReminders(
                from = now.toInstant().toString(),
                to = now.plusHours(ReminderWindowHours).toInstant().toString(),
                tz = now.zone.id,
            ).bodyOrThrow().reminders
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        synchronized(alarmsLock) {
            if (asked != turn) return false
            if (due == null) {
                scheduleRefresh(now.toInstant(), null)
                return false
            }
            apply(planAlarms(known(), due, now.toInstant()), now.toInstant())
        }
        true
    }

    private fun known(): Map<String, String> = prefs.all.mapNotNull { (k, v) -> (v as? String)?.let { k to it } }.toMap()

    private fun apply(plan: AlarmPlan, now: Instant) {
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        plan.cancel.forEach { cancel(alarms, it) }
        // Before the alarms: one that rings at once is known.
        prefs.edit {
            plan.cancel.forEach { remove(it) }
            plan.set.forEach { putString(it.key, it.at) }
        }
        // First: it must have its place whatever becomes of the others.
        scheduleRefresh(now, plan.until)
        val refused = plan.set.dropWhile { set(alarms, it) }
        if (refused.isEmpty()) return
        Log.w(TAG, "the system took no more alarms, ${refused.size} reminders wait for the next reading")
        refused.forEach { cancel(alarms, it.key) }
        prefs.edit { refused.forEach { remove(it.key) } }
    }

    /** False when the system refuses it: the app has too many alarms ([IllegalStateException]). */
    private fun set(alarms: AlarmManager, reminder: DueReminder): Boolean {
        val at = Instant.parse(reminder.at).toEpochMilli()
        return try {
            val intent = ReminderReceiver.showIntent(context, reminder.key, reminder)
            try {
                if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
                    alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
                } else {
                    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
                }
            } catch (_: SecurityException) {
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
            }
            true
        } catch (_: RuntimeException) {
            false
        }
    }

    private fun cancel(alarms: AlarmManager, key: String) {
        val intent = ReminderReceiver.existingIntent(context, key) ?: return
        alarms.cancel(intent)
        intent.cancel()
    }

    /** The next reading of the list, inexact; on a sleeping phone too when reminders wait for it ([until]). */
    private fun scheduleRefresh(now: Instant, until: Instant?) {
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        val at = refreshAt(now, until).toEpochMilli()
        val intent = ReminderReceiver.refreshIntent(context)
        try {
            if (until == null) alarms.set(AlarmManager.RTC, at, intent) else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        } catch (_: RuntimeException) {
            // No room for one more: the agenda reads the list again when it opens.
        }
    }

    /** Signed out, or another account: no event of the last one rings, and what is still being read sets nothing. */
    fun forget(): Unit = synchronized(alarmsLock) {
        turn++
        val alarms = context.getSystemService(AlarmManager::class.java)
        if (alarms != null) {
            known().keys.forEach { cancel(alarms, it) }
            alarms.cancel(ReminderReceiver.refreshIntent(context))
        }
        prefs.edit(commit = true) { clear() }
    }

    internal companion object {
        const val PREFS = "agenda_reminders"
        private const val TAG = "AgendaReminders"

        /** An alarm of the last account the system kept all the same is not known any more. */
        fun rings(context: Context, key: String?): Boolean =
            key != null && context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).contains(key)
    }
}

/** The alarm of a reminder (shows it), of the next reading of the list, or the phone restarting (reads it). */
@AndroidEntryPoint
class ReminderReceiver : BroadcastReceiver() {
    @Inject
    lateinit var scheduler: AlarmReminderScheduler

    @Inject
    lateinit var sessions: SessionRepository

    @Inject
    lateinit var push: PushRegistrar

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_SHOW -> if (sessions.state.value !is AuthState.SignedOut && AlarmReminderScheduler.rings(context, intent.getStringExtra(EXTRA_KEY))) {
                ReminderNotifier(context).show(intent, hidden = push.hidesContent())
            }
            ACTION_REFRESH, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIMEZONE_CHANGED -> {
                if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) scheduler.alarmsLost()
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

        private fun intentOf(context: Context, key: String): Intent =
            Intent(context, ReminderReceiver::class.java).setAction(ACTION_SHOW).setData("plimail-reminder:${android.net.Uri.encode(key)}".toUri())

        /** The one [showIntent] made for [key], null when there is none. */
        internal fun existingIntent(context: Context, key: String): PendingIntent? =
            PendingIntent.getBroadcast(context, 0, intentOf(context, key), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_NO_CREATE)

        /** The same key always gives the same PendingIntent, so an alarm can be moved or cancelled. */
        internal fun showIntent(context: Context, key: String, reminder: DueReminder): PendingIntent {
            val intent = intentOf(context, key)
                .putExtra(EXTRA_KEY, reminder.key)
                .putExtra(EXTRA_SUMMARY, reminder.summary.take(MaxReminderText))
                .putExtra(EXTRA_LOCATION, reminder.location?.take(MaxReminderText))
                .putExtra(EXTRA_START, reminder.start)
                .putExtra(EXTRA_ALL_DAY, reminder.allDay)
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
    /** [hidden]: « Aperçu des notifications : Aucun », the time only, as the reminder the server pushes then. */
    fun show(intent: Intent, hidden: Boolean = false) {
        val key = intent.getStringExtra(ReminderReceiver.EXTRA_KEY) ?: return
        context.getSharedPreferences(AlarmReminderScheduler.PREFS, Context.MODE_PRIVATE).edit { remove(key) }
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val res = context.resources
        val summary = when {
            hidden -> res.getString(R.string.reminder_notification_public)
            else -> intent.getStringExtra(ReminderReceiver.EXTRA_SUMMARY)?.takeIf { it.isNotBlank() } ?: res.getString(R.string.event_untitled)
        }
        val text = whenText(
            start = intent.getStringExtra(ReminderReceiver.EXTRA_START) ?: return,
            allDay = intent.getBooleanExtra(ReminderReceiver.EXTRA_ALL_DAY, false),
            location = if (hidden) null else intent.getStringExtra(ReminderReceiver.EXTRA_LOCATION),
            zone = ZoneId.systemDefault(),
            today = LocalDate.now(),
            todayLabel = res.getString(R.string.reminder_notification_today),
            tomorrowLabel = res.getString(R.string.reminder_notification_tomorrow),
            allDayLabel = res.getString(R.string.agenda_all_day),
            h24 = TimeFormatStore.uses24Hour(context),
        )
        Notices.ensureChannel(context, NoticeKind.Calendar)
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            it.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            PendingIntent.getActivity(context, key.hashCode(), it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        val notification = Notices.style(
            context,
            NoticeKind.Calendar,
            NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_event)
                .setContentTitle(summary)
                .setContentText(text),
        )
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                Notices.style(
                    context,
                    NoticeKind.Calendar,
                    NotificationCompat.Builder(context, CHANNEL_ID)
                        .setSmallIcon(R.drawable.ic_stat_event)
                        .setContentTitle(res.getString(R.string.reminder_notification_public)),
                ).build(),
            )
            .setGroup(NoticeKind.Calendar.group)
            // The same reminder pushed by the instance (core:push) has this tag too: replaced without a second sound.
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            NotificationManagerCompat.from(context).notify("reminder:$key", 1, notification)
            Notices.postSummary(context, NoticeKind.Calendar, R.drawable.ic_stat_event)
        } catch (_: SecurityException) {
            // The permission was taken back between the check and here.
        }
    }

    companion object {
        private val CHANNEL_ID = NoticeKind.Calendar.channelId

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
