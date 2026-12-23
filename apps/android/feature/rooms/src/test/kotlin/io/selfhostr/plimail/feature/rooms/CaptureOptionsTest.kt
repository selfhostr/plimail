package io.selfhostr.plimail.feature.rooms

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** What the noise reduction switch asks of LiveKit's microphone capture. */
class CaptureOptionsTest {
    @Test
    fun `on, the suppressor, the high-pass filter and the typing detection are on`() {
        val o = captureOptions(true)
        assertTrue(o.noiseSuppression)
        assertTrue(o.highPassFilter)
        assertTrue(o.typingNoiseDetection)
    }

    @Test
    fun `off, only the noise processing goes while echo cancellation and gain control stay`() {
        val o = captureOptions(false)
        assertFalse(o.noiseSuppression)
        assertFalse(o.highPassFilter)
        assertFalse(o.typingNoiseDetection)
        assertTrue(o.echoCancellation)
        assertTrue(o.autoGainControl)
    }
}
