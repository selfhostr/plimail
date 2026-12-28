package io.selfhostr.plimail.core.network

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class NotificationPlacesTest {
    @Test
    fun `the four choices are two halves`() {
        assertEquals(
            listOf("all" to (true to true), "computer" to (true to false), "phone" to (false to true), "none" to (false to false)),
            NotificationPlaces.CHOICES.map { it to (NotificationPlaces.computer(it) to NotificationPlaces.phone(it)) },
        )
        NotificationPlaces.CHOICES.forEach { assertEquals(it, NotificationPlaces.of(NotificationPlaces.computer(it), NotificationPlaces.phone(it))) }
    }

    @Test
    fun `changing the phone keeps the computer and the other way round`() {
        assertEquals("computer", NotificationPlaces.withPhone("all", false))
        assertEquals("all", NotificationPlaces.withPhone("computer", true))
        assertEquals("phone", NotificationPlaces.withPhone("none", true))
        assertEquals("none", NotificationPlaces.withPhone("none", false))
        assertEquals("none", NotificationPlaces.withPhone("phone", false))
        assertEquals("phone", NotificationPlaces.withComputer("all", false))
        assertEquals("all", NotificationPlaces.withComputer("phone", true))
    }

    @Test
    fun `an older server or an unknown value falls back to the mute switch`() {
        assertNull(NotificationPlaces.known("everywhere"))
        assertNull(NotificationPlaces.known(null))
        assertEquals("none", NotificationPlaces.ofAccount(null, true))
        assertEquals("all", NotificationPlaces.ofAccount(null, false))
        assertEquals("all", NotificationPlaces.ofAccount("everywhere", false))
        assertEquals("phone", NotificationPlaces.ofAccount("phone", true))
        assertTrue(NotificationPlaces.phone("phone"))
        assertFalse(NotificationPlaces.computer("phone"))
    }
}
