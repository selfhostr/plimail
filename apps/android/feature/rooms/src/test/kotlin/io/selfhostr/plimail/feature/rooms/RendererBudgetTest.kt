package io.selfhostr.plimail.feature.rooms

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Video renderers and the camera's publication: the engine's rules that do not need a real room. */
class RendererBudgetTest {
    private fun r(id: Int, loose: Long, attached: Boolean) = RendererInfo(id, loose, attached)

    @Test
    fun `nothing is dropped while there is room and every view is held`() {
        assertEquals(emptyList<Int>(), renderersToDrop(listOf(r(0, 100, true), r(1, 50, true))))
    }

    @Test
    fun `a view not yet attached is given time, an abandoned one is dropped`() {
        val live = listOf(r(0, 100, false), r(1, RENDERER_ATTACH_GRACE_MS + 1, false), r(2, 90_000, true))
        assertEquals(listOf(1), renderersToDrop(live))
    }

    @Test
    fun `a picture on screen is never taken, however many there are and however old`() {
        val live = (0 until 40).map { r(it, 10_000_000L + it, true) }
        assertEquals(emptyList<Int>(), renderersToDrop(live))
    }

    @Test
    fun `a grid that makes many tiles at once keeps them all until they are attached`() {
        assertEquals(emptyList<Int>(), renderersToDrop((0 until 20).map { r(it, 0, false) }))
    }

    @Test
    fun `among many pictures only the abandoned view goes`() {
        val live = (0 until 15).map { r(it, 10_000L + it, true) } + r(15, 60_000, false)
        assertEquals(listOf(15), renderersToDrop(live))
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
