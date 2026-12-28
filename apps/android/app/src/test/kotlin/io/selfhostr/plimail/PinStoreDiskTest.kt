package io.selfhostr.plimail

import io.selfhostr.plimail.core.auth.PinRecord
import io.selfhostr.plimail.core.auth.SharedPreferencesPinStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

/** The count of PIN tries on the real preferences: core/auth has no Robolectric. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class PinStoreDiskTest {
    private val context = RuntimeEnvironment.getApplication()
    private val store = SharedPreferencesPinStore(context)
    private val files = File(context.dataDir, "shared_prefs")

    @Test
    fun `what the disk refused is not remembered either, and everything can go`() {
        val kept = PinRecord("d1", tries = 1, sealed = "s")
        assertTrue(store.write(kept))
        files.setWritable(false)
        // Root writes all the same: nothing refuses here.
        assumeFalse(files.canWrite())
        try {
            assertFalse(store.write(kept.copy(tries = 2, checking = true)))
        } finally {
            files.setWritable(true)
        }
        assertEquals(kept, store.read())
        store.erase()
        assertEquals(PinRecord(), store.read())
        assertEquals(PinRecord(), SharedPreferencesPinStore(context).read())
    }
}
