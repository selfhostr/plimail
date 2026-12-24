package io.selfhostr.plimail.core.ui

import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class SecretClipboardTest {
    private val context = RuntimeEnvironment.getApplication()
    private val system = context.getSystemService(ClipboardManager::class.java)
    private val clipboard = SecretClipboard(context)

    @Test
    fun `a copied secret is marked as one`() {
        for (clip in listOf(secretClip("ABCD1234"), secretClip("a\nb", RECOVERY_CODES))) {
            assertTrue(clip.description.extras.getBoolean("android.content.extra.IS_SENSITIVE"))
        }
    }

    @Test
    fun `the secret leaves the clipboard, but not the recovery codes nor what was copied since`() {
        system.setPrimaryClip(secretClip("ABCD1234"))
        clipboard.forget()
        assertFalse(system.hasPrimaryClip())
        for (kept in listOf(secretClip("codes", RECOVERY_CODES), ClipData.newPlainText("", "autre chose"))) {
            system.setPrimaryClip(kept)
            clipboard.forget()
            assertEquals(kept.getItemAt(0).text, system.primaryClip!!.getItemAt(0).text)
        }
    }
}
