package io.selfhostr.plimail.feature.maillist

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.decodeIcon
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.time.ZoneOffset
import java.time.ZonedDateTime

/** What a sender chooses in a row of the list: its texts and its icon. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class)
class HeavyRowsTest {
    @Test
    fun `a text of 100 KB is cut before the row measures it`() {
        val long = "x".repeat(100_000)
        val row = MailRow(id = "1", folder = "INBOX", accountId = "a", subject = long, fromName = long, snippet = long)
            .toItem(ZonedDateTime.of(2026, 12, 3, 12, 0, 0, 0, ZoneOffset.UTC), unified = false)
        assertEquals(listOf(400, 400, 400, 400), listOf(row.subject!!.length, row.sender.length, row.preview!!.length, row.name.length))
    }

    @Test
    fun `an icon of thousands of pixels a side is decoded small`() {
        val png = ByteArrayOutputStream().also { Bitmap.createBitmap(5200, 5200, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        assertTrue("within what the server lets through: ${png.size}", png.size <= 100 * 1024 * 4)
        // Whole, it is over the 100 MB a canvas refuses to draw, by throwing.
        assertTrue(BitmapFactory.decodeByteArray(png, 0, png.size).byteCount > 100 * 1024 * 1024)
        val icon = decodeIcon(png)!!
        assertTrue("${icon.width}", icon.width <= 512)
        assertNull(decodeIcon("<html>".toByteArray()))
    }
}
