package io.selfhostr.plimail.core.ui

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.LocalTime

class TimeFormatTest {
    @Test
    fun `the clock follows the choice, and the phone's on automatic`() {
        assertTrue(TimeFormat.TwentyFourHour.uses24Hour(phone24 = false))
        assertFalse(TimeFormat.TwelveHour.uses24Hour(phone24 = true))
        assertTrue(TimeFormat.Auto.uses24Hour(phone24 = true))
        assertFalse(TimeFormat.Auto.uses24Hour(phone24 = false))
        assertEquals(TimeFormat.Auto, TimeFormat.of("13"))
        assertEquals(TimeFormat.TwentyFourHour, TimeFormat.of("24"))
    }

    @Test
    fun `times and hours in 24 and 12 hours`() {
        assertEquals("09:05", clockText(LocalTime.of(9, 5), h24 = true))
        assertEquals("9:05 AM", clockText(LocalTime.of(9, 5), h24 = false))
        assertEquals("12:30 AM", clockText(LocalTime.of(0, 30), h24 = false))
        assertEquals("2:30 PM", TimeFormat.TwelveHour.example(phone24 = true))
        assertEquals("00:00", hourText(0, h24 = true))
        assertEquals("12 AM", hourText(0, h24 = false))
        assertEquals("1 PM", hourText(13, h24 = false))
    }

    @Test
    fun `the store keeps each new choice once`() {
        val saved = mutableListOf<TimeFormat>()
        val store = TimeFormatStore(TimeFormat.Auto) { saved += it }
        store.set(TimeFormat.TwelveHour)
        store.set(TimeFormat.TwelveHour)
        assertEquals(TimeFormat.TwelveHour, store.format.value)
        assertEquals(listOf(TimeFormat.TwelveHour), saved)
    }
}
