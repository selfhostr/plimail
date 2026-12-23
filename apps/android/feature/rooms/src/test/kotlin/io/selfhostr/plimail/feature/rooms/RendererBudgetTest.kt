package io.selfhostr.plimail.feature.rooms

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Video renderers and the camera's publication: the engine's rules that do not need a real room. */
class RendererBudgetTest {
    private fun r(id: Int, age: Long, attached: Boolean) = RendererInfo(id, age, attached)

    @Test
    fun `nothing is dropped while there is room and every view is held`() {
        assertEquals(emptyList<Int>(), renderersToDrop(listOf(r(0, 100, true), r(1, 50, true)), max = 12))
    }

    @Test
    fun `a view not yet attached is given time, an abandoned one is dropped`() {
        val live = listOf(r(0, 100, false), r(1, RENDERER_ATTACH_GRACE_MS + 1, false), r(2, 90_000, true))
        assertEquals(listOf(1), renderersToDrop(live, max = 12))
    }

    @Test
    fun `a full room drops the oldest held view so that the new one makes max`() {
        val live = (0 until 12).map { r(it, 10_000L + it, true) }
        // Id 11 has the greatest age: it goes.
        assertEquals(listOf(11), renderersToDrop(live, max = 12))
    }

    @Test
    fun `abandoned views go first and the live ones stay if that is enough`() {
        val live = (0 until 11).map { r(it, 10_000L + it, true) } + r(11, 60_000, false)
        assertEquals(listOf(11), renderersToDrop(live, max = 12))
    }

    @Test
    fun `the camera is on only if the room still publishes the very track the engine made`() {
        val track = Any()
        assertTrue(cameraStillPublished(track, track))
        assertFalse(cameraStillPublished(null, track))
        assertFalse(cameraStillPublished(Any(), track))
        assertFalse(cameraStillPublished(null, null))
    }
}
