package io.selfhostr.plimail.feature.agenda

import android.app.AlarmManager
import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.models.DueReminder
import io.selfhostr.plimail.api.models.Occurrence
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.runBlocking
import org.junit.After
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
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowAlarmManager
import java.time.Duration
import java.time.Instant
import java.time.LocalDate

/** The system's own limit, reached with [room] alarms. */
@Implements(AlarmManager::class)
class LimitedAlarmManager : ShadowAlarmManager() {
    @Implementation
    public override fun setExactAndAllowWhileIdle(type: Int, triggerAtMs: Long, operation: PendingIntent) {
        limit()
        super.setExactAndAllowWhileIdle(type, triggerAtMs, operation)
    }

    @Implementation
    public override fun setAndAllowWhileIdle(type: Int, triggerAtMs: Long, operation: PendingIntent) {
        limit()
        super.setAndAllowWhileIdle(type, triggerAtMs, operation)
    }

    private fun limit() = check(scheduledAlarms.size < room) { "Maximum limit of concurrent alarms 500 reached for uid" }

    companion object {
        var room = 500
    }
}

/** An event that repeats every minute, in the reminders and in the agenda. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, shadows = [LimitedAlarmManager::class])
class ManyEventsTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val mock = MockServer(token = "plmd_t")
    private val scheduler = AlarmReminderScheduler(context, mock.api<CalendarApi>(), Fixtures.clock)
    private val alarms get() = shadowOf(context.getSystemService(AlarmManager::class.java)).scheduledAlarms
    private val now: Instant = Fixtures.now.toInstant()

    @After
    fun close() {
        LimitedAlarmManager.room = 500
        mock.close()
    }

    private fun json(event: String, at: Instant) =
        """{"key":"$event||${at.epochSecond / 60}","eventId":"$event","calendarId":"c","recurrenceId":null,"summary":"$event","location":null,"allDay":false,"start":"$at","end":"$at","at":"$at"}"""

    private val everyMinute = (1L..4320L).map { now.plusSeconds(60 * it) }

    /** 4320 of one event over three days, and one of another on the last day. */
    private val flood = (everyMinute.map { json("minute", it) } + json("dentist", now.plus(Duration.ofHours(70)))).joinToString(",", """{"reminders":[""", "]}")

    private fun prefs() = context.getSharedPreferences("agenda_reminders", Context.MODE_PRIVATE).all

    @Test
    fun `few alarms are set, the nearest of every event, and the list is read again before they run out`() = runBlocking {
        mock.enqueueJson(200, flood)
        assertTrue(scheduler.sync())
        assertEquals(MaxReminderAlarms + 1, alarms.size)
        assertEquals(MaxReminderAlarms, prefs().size)
        assertTrue(prefs().keys.any { it.startsWith("dentist") })
        // The 99 nearest have an alarm, the 100th has none: read again a quarter of an hour before it.
        val refresh = alarms.single { shadowOf(it.operation).savedIntent.action == ReminderReceiver.ACTION_REFRESH }
        assertEquals(now.plusSeconds(60 * (100 - ReminderRefreshFloorMinutes)).toEpochMilli(), refresh.triggerAtTime)
    }

    @Test
    fun `a system that takes no more alarms ends nothing, and what it refused is not taken for set`() = runBlocking {
        LimitedAlarmManager.room = 11
        mock.enqueueJson(200, flood)
        assertTrue(scheduler.sync())
        assertEquals(11, alarms.size)
        assertEquals(10, prefs().size)
        // Room again: the others are set.
        LimitedAlarmManager.room = 500
        mock.enqueueJson(200, flood)
        assertTrue(scheduler.sync())
        assertEquals(MaxReminderAlarms + 1, alarms.size)
    }

    @Test
    fun `after a restart of the phone every alarm is set again`() = runBlocking {
        val one = """{"reminders":[${json("dentist", now.plusSeconds(3600))}]}"""
        mock.enqueueJson(200, one)
        scheduler.sync()
        val manager = context.getSystemService(AlarmManager::class.java)
        alarms.toList().forEach { manager.cancel(it.operation!!) }
        assertEquals(0, alarms.size)
        scheduler.alarmsLost()
        mock.enqueueJson(200, one)
        scheduler.sync()
        assertEquals(2, alarms.size)
    }

    @Test
    fun `the person gone, no alarm and no title is left, and an answer on its way sets nothing`() = runBlocking {
        mock.enqueueJson(200, flood)
        scheduler.sync()
        val key = prefs().keys.first()
        assertNotNull(ReminderReceiver.existingIntent(context, key))
        assertTrue(AlarmReminderScheduler.rings(context, key))
        scheduler.forget()
        assertEquals(0, alarms.size)
        assertEquals(emptyMap<String, Any>(), prefs())
        assertNull(ReminderReceiver.existingIntent(context, key))
        assertFalse(AlarmReminderScheduler.rings(context, key))
    }

    @Test
    fun `the refresh is never sooner than a quarter of an hour nor later than usual`() {
        val usual = now.plusSeconds(ReminderRefreshHours * 3600)
        assertEquals(usual, refreshAt(now, null))
        assertEquals(usual, refreshAt(now, now.plusSeconds(48 * 3600)))
        assertEquals(now.plusSeconds(900), refreshAt(now, now.plusSeconds(60)))
        assertEquals(now.plusSeconds(3600 - 900), refreshAt(now, now.plusSeconds(3600)))
    }

    @Test
    fun `what a reminder says is cut before the system holds it`() {
        val long = "x".repeat(2_000_000)
        val at = now.plusSeconds(60).toString()
        val intent: Intent = shadowOf(ReminderReceiver.showIntent(context, "k", DueReminder("k", "e", "c", null, long, long, false, at, at, at))).savedIntent
        assertEquals(300, intent.getStringExtra(ReminderReceiver.EXTRA_SUMMARY)!!.length)
        assertEquals(300, intent.getStringExtra(ReminderReceiver.EXTRA_LOCATION)!!.length)
    }

    @Test
    fun `with the previews off a reminder says when, not what nor where`() {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val at = Instant.now().plusSeconds(3600).toString()
        val intent = shadowOf(ReminderReceiver.showIntent(context, "k", DueReminder("k", "e", "c", null, "Entretien", "Bureau 4", false, at, at, at))).savedIntent
        val manager = context.getSystemService(android.app.NotificationManager::class.java)
        fun shown(hidden: Boolean): String {
            ReminderNotifier(context).show(intent, hidden)
            return manager.activeNotifications.single { it.tag == "reminder:k" }.notification.extras.let { "${it.getCharSequence("android.title")} ${it.getCharSequence("android.text")}" }
        }
        assertTrue(shown(hidden = false).let { "Entretien" in it && "Bureau 4" in it })
        assertFalse(shown(hidden = true).let { "Entretien" in it || "Bureau 4" in it })
    }

    private val model = Fixtures.events.first { it.id == "e-sport" }

    private fun occurrence(event: String, start: Instant, length: Duration = Duration.ofMinutes(1)): Occurrence =
        model.copy(id = "$event:$start", eventId = event, start = start.toString(), end = start.plus(length).toString())

    @Test
    fun `the views draw a bounded number of events a day, and never lose the ordinary ones to it`() {
        val range = DayRange(LocalDate.of(2026, 11, 30), LocalDate.of(2027, 1, 10))
        val first = range.start.atStartOfDay(Fixtures.zone).toInstant()
        // Every minute for six weeks, each lasting a month; a second one; then the real events, last.
        val all = (0L until 60_000L).map { occurrence("minute", first.plusSeconds(60 * it), Duration.ofDays(30)) } +
            (0L until 30_000L).map { occurrence("other", first.plusSeconds(120 * it)) } + Fixtures.events
        val kept = all.drawable(range, Fixtures.zone)
        assertTrue(kept.size <= MaxEvents)
        assertTrue(kept.containsAll(Fixtures.events))
        generateSequence(range.start) { it.plusDays(1) }.takeWhile { !it.isAfter(range.end) }.forEach { day ->
            assertTrue(kept.on(day, Fixtures.zone).size <= MaxDayEvents)
        }
        assertEquals(Fixtures.events, Fixtures.events.drawable(range, Fixtures.zone))
    }
}
