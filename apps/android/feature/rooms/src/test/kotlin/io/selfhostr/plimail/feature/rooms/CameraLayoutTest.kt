package io.selfhostr.plimail.feature.rooms

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** Where the cameras go on the call screen. */
class CameraLayoutTest {
    private fun person(id: String, camera: Boolean) = RoomPerson(id, id, local = false, muted = false, speaking = false, sharing = false, camera = camera)

    @Test
    fun `nobody films, nothing above the list`() {
        assertEquals(CameraArrangement.None, cameraArrangement(0, sharing = false, landscape = false))
        assertEquals(CameraArrangement.None, cameraArrangement(0, sharing = true, landscape = true))
    }

    @Test
    fun `one camera is one full width picture, two are stacked upright and side by side across`() {
        assertEquals(CameraArrangement.Single, cameraArrangement(1, false, false))
        assertEquals(CameraArrangement.Single, cameraArrangement(1, false, true))
        assertEquals(CameraArrangement.Stacked, cameraArrangement(2, false, false))
        assertEquals(CameraArrangement.SideBySide, cameraArrangement(2, false, true))
    }

    @Test
    fun `three or more are a grid`() {
        assertEquals(CameraArrangement.Grid, cameraArrangement(3, false, false))
        assertEquals(CameraArrangement.Grid, cameraArrangement(9, false, true))
    }

    @Test
    fun `with a shared screen the cameras are a strip, whatever their number`() {
        assertEquals(CameraArrangement.Strip, cameraArrangement(1, true, false))
        assertEquals(CameraArrangement.Strip, cameraArrangement(5, true, true))
    }

    @Test
    fun `a lone picture keeps its shape between 3 by 4 and 16 by 9`() {
        assertEquals(16f / 9f, singleRatio(16f / 9f))
        assertEquals(16f / 9f, singleRatio(2.4f))
        assertEquals(0.75f, singleRatio(9f / 16f))
        assertEquals(1f, singleRatio(1f))
        assertEquals(16f / 9f, singleRatio(0f))
        assertEquals(16f / 9f, singleRatio(Float.NaN))
    }

    @Test
    fun `tiles of the other arrangements are 16 by 9`() {
        assertEquals(16f / 9f, tileRatio(CameraArrangement.Grid, 0.75f))
        assertEquals(16f / 9f, tileRatio(CameraArrangement.Stacked, 1f))
        assertEquals(0.75f, tileRatio(CameraArrangement.Single, 0.5f))
    }

    @Test
    fun `those who film leave the plain list`() {
        val all = listOf(person("a", true), person("b", false), person("c", true))
        assertEquals(listOf("a", "c"), filming(all).map { it.identity })
        assertEquals(listOf("b"), listed(all).map { it.identity })
    }
}
