package io.selfhostr.plimail

import android.view.View
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class LockCoverTest {
    private val content = View(RuntimeEnvironment.getApplication())
    private val cover = LockCover(content)

    @Test
    fun `a return that locks shows nothing until the lock is there`() {
        cover.resumed(locked = false)
        assertEquals(1f, content.alpha)
        cover.resumed(locked = true)
        assertEquals(0f, content.alpha)
        cover.lockShown(true)
        assertEquals(1f, content.alpha)
        // The biometric prompt pauses and resumes the activity: the lock stays in sight.
        cover.resumed(locked = true)
        assertEquals(1f, content.alpha)
        cover.lockShown(false)
        assertEquals(1f, content.alpha)
    }

    @Test
    fun `opened before the lock was drawn, the app comes back`() {
        cover.resumed(locked = true)
        cover.unlocked()
        assertEquals(1f, content.alpha)
    }
}
