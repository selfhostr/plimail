package io.selfhostr.plimail.feature.compose.scheduled

import io.selfhostr.plimail.api.models.ScheduledSendStatus
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.ZoneId

class ScheduledRulesTest {
    private val now = Instant.parse("2026-12-26T10:00:00Z")

    @Test
    fun `what can be done follows where the mail stands`() {
        val all = listOf(ScheduledAction.ChangeTime, ScheduledAction.SendNow, ScheduledAction.ToDraft, ScheduledAction.Cancel)
        assertEquals(all, actionsOf(scheduled(ScheduledSendStatus.SCHEDULED), now))
        assertEquals(listOf(ScheduledAction.Cancel), actionsOf(scheduled(ScheduledSendStatus.SCHEDULED, sendingNow = true), now))
        assertEquals(emptyList<ScheduledAction>(), actionsOf(scheduled(ScheduledSendStatus.SENDING), now))
        assertEquals(emptyList<ScheduledAction>(), actionsOf(scheduled(ScheduledSendStatus.SENT), now))
        assertFalse(ScheduledAction.Cancel in actionsOf(scheduled(ScheduledSendStatus.UNCERTAIN), now))
    }

    @Test
    fun `a paused one keeps its date only while it is ahead, and needs its account for another`() {
        assertEquals(ScheduledAction.KeepTime, actionsOf(scheduled(ScheduledSendStatus.PAUSED, pauseReason = "restored"), now).first())
        assertEquals(ScheduledAction.ChangeTime, actionsOf(scheduled(ScheduledSendStatus.PAUSED, sendAt = "2026-12-26T10:00:30Z"), now).first())
        assertEquals(ScheduledAction.SendNow, actionsOf(scheduled(ScheduledSendStatus.PAUSED, pauseReason = "needs_reauth"), now).first())
    }

    @Test
    fun `a cancelled one can be restored until its end`() {
        assertEquals(listOf(ScheduledAction.Restore), actionsOf(scheduled(ScheduledSendStatus.CANCELLED, restoreUntil = "2026-12-26T10:05:00Z"), now))
        assertTrue(actionsOf(scheduled(ScheduledSendStatus.CANCELLED, restoreUntil = "2026-12-26T09:55:00Z"), now).isEmpty())
    }

    @Test
    fun `the year is said when it is another`() {
        val zone = ZoneId.of("Europe/Zurich")
        assertFalse(whenLabel(Instant.parse("2026-12-28T07:00:00Z"), true, now, zone).contains("2026"))
        assertTrue(whenLabel(Instant.parse("2027-01-04T07:00:00Z"), true, now, zone).contains("2027"))
    }
}
