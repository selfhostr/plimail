package io.selfhostr.plimail.feature.rooms

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Only a tap joins a room: a screen that comes back (rotation, unlock, process death) never joins again. */
class CallEntryTest {
    private fun state(phase: CallPhase) = CallState(phase = phase, roomId = "r1")

    @Test
    fun `the first time on the screen joins after a tap, and only offers it without one`() {
        assertEquals(Entry.Join, entry(entered = false, asking = false, state = CallState(), asked = true))
        assertEquals(Entry.Ask, entry(entered = false, asking = false, state = CallState(), asked = false))
    }

    @Test
    fun `a screen that had entered and finds no call goes back instead of joining`() {
        // Left from the notification, removed and closed, or restored after the process died.
        assertEquals(Entry.Leave, entry(entered = true, asking = false, state = CallState(), asked = false))
    }

    @Test
    fun `a screen that had entered stays while there is a call, or the failure to show`() {
        for (p in listOf(CallPhase.Joining, CallPhase.Connected, CallPhase.Reconnecting, CallPhase.Failed)) {
            assertEquals(Entry.Stay, entry(true, false, state(p), asked = false))
        }
    }

    @Test
    fun `the permission dialog of the join is not a call that ended`() {
        assertEquals(Entry.Stay, entry(entered = true, asking = true, state = CallState(), asked = false))
    }

    @Test
    fun `swiping the app away ends the call only when its notification is not shown`() {
        assertTrue(leaveWhenTaskRemoved(notificationsAllowed = false))
        assertFalse(leaveWhenTaskRemoved(notificationsAllowed = true))
    }

    @Test
    fun `the notification is posted again only for what it shows`() {
        val a = CallState(phase = CallPhase.Connected, roomId = "r1", roomName = "Atelier")
        val busy = a.copy(people = listOf(person("u2", speaking = true)), canManage = true, sharing = true)
        assertEquals(notificationKey(a), notificationKey(busy))
        assertFalse(notificationKey(a) == notificationKey(a.copy(micMuted = true)))
        assertFalse(notificationKey(a) == notificationKey(a.copy(phase = CallPhase.Reconnecting)))
        assertFalse(notificationKey(a) == notificationKey(a.copy(roomName = "Autre")))
    }
}
