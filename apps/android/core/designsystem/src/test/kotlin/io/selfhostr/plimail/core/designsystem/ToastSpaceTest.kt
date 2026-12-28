package io.selfhostr.plimail.core.designsystem

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** The toast sits above the highest bar at the bottom, and drops when a bar goes. */
class ToastSpaceTest {
    @Test
    fun noBarMeansTheBottomOfTheScreen() {
        assertEquals(0, ToastSpace().floor)
    }

    @Test
    fun theHighestBarWins() {
        val space = ToastSpace()
        val bar = Any()
        val selection = Any()
        space.report(bar, 180)
        space.report(selection, 150)
        assertEquals(180, space.floor)
        space.forget(bar)
        assertEquals(150, space.floor)
    }

    @Test
    fun aBarSlidOutOfSightCountsNoMore() {
        val space = ToastSpace()
        val bar = Any()
        space.report(bar, 180)
        space.report(bar, 90)
        assertEquals(90, space.floor)
        space.report(bar, 0)
        assertEquals(0, space.floor)
    }
}
