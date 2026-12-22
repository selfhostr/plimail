package io.selfhostr.plimail.feature.rooms

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** The pinch zoom of a shared screen: bounded, and a zoomed picture never leaves its frame. */
class ShareViewerTest {
    @Test
    fun `the zoom stays between 1 and the maximum`() {
        assertEquals(1f, nextZoom(1f, 0.5f))
        assertEquals(2f, nextZoom(1f, 2f))
        assertEquals(MAX_ZOOM, nextZoom(4f, 3f))
        assertEquals(1f, nextZoom(1.2f, 0.1f))
    }

    @Test
    fun `an unzoomed picture cannot be moved, a zoomed one by half of what the zoom adds`() {
        assertEquals(0f, panLimit(1080f, 1f))
        assertEquals(540f, panLimit(1080f, 2f))
        assertEquals(2160f, panLimit(1080f, 5f))
    }
}
