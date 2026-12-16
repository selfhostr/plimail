package io.selfhostr.plimail.feature.maillist

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class ListTimeTest {
    private val today = NOON.toLocalDate()
    private fun at(iso: String) = listTime(parseDate(iso, NOON.zone), today)

    @Test
    fun `today the hour in local time, then yesterday, the weekday, the date`() {
        assertEquals(ListTime.Clock("08:03"), at("2026-12-03T07:03:00Z"))
        assertEquals(ListTime.Yesterday, at("2026-12-02T22:00:00Z"))
        // 23:30 UTC on the 2nd is 00:30 on the 3rd in Zurich.
        assertEquals(ListTime.Clock("00:30"), at("2026-12-02T23:30:00Z"))
        assertEquals(ListTime.Day("Lun."), at("2026-11-30T10:00:00Z"))
        assertEquals(ListTime.Day("12 nov."), at("2026-11-12T10:00:00Z"))
        // As on iOS: never the year.
        assertEquals(ListTime.Day("5 juil."), at("2025-07-05T10:00:00Z"))
        assertEquals(ListTime.Unknown, at("not a date"))
    }

    @Test
    fun `initials and colours of the account pills`() {
        assertEquals("NR", initialsOf("Noé Rochat"))
        assertEquals("HE", initialsOf("hello@exemple.ch"))
        assertEquals("?", initialsOf(""))
        assertEquals(0xFF2FD17CL, parseColor("#2fd17c"))
        assertEquals(null, parseColor("blue"))
    }

    @Test
    fun `a short swipe opens the buttons, a long one runs the outermost`() {
        val width = 1000f
        val one = 200f
        val three = 600f
        assertEquals(SwipeSettle.Close, swipeSettle(80f, width, one, three))
        assertEquals(SwipeSettle.OpenLeading, swipeSettle(120f, width, one, three))
        assertEquals(SwipeSettle.FullLeading, swipeSettle(650f, width, one, three))
        assertEquals(SwipeSettle.Close, swipeSettle(-250f, width, one, three))
        assertEquals(SwipeSettle.OpenTrailing, swipeSettle(-350f, width, one, three))
        assertEquals(SwipeSettle.FullTrailing, swipeSettle(-650f, width, one, three))
        // No buttons on that side: nothing opens.
        assertEquals(SwipeSettle.Close, swipeSettle(-650f, width, one, 0f))
    }
}
