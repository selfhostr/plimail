package io.selfhostr.plimail.feature.contacts.phone

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.ContactsContract.CommonDataKinds.Phone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class)
class PhoneContactTest {
    @Test
    fun `birthdays Android can read, and no other`() {
        assertEquals("1980-05-12", birthdayOf("1980-05-12"))
        assertEquals("1980-05-12", birthdayOf("19800512"))
        assertEquals("--05-12", birthdayOf("--0512"))
        listOf(null, "", "May 1980", "1980", "---12").forEach { assertNull(birthdayOf(it)) }
    }

    @Test
    fun `the kind of a number`() {
        assertEquals(Phone.TYPE_MOBILE, phoneType(listOf("work", "CELL")))
        assertEquals(Phone.TYPE_FAX_HOME, phoneType(listOf("home", "fax")))
        assertEquals(Phone.TYPE_OTHER, phoneType(listOf("voice")))
    }

    @Test
    fun `a photo is made small, a broken one is left out`() {
        val png = ByteArrayOutputStream().also { Bitmap.createBitmap(1200, 600, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        val small = Base64.getDecoder().decode(smallPhoto("data:image/png;base64," + Base64.getEncoder().encodeToString(png)))
        val read = BitmapFactory.decodeByteArray(small, 0, small.size)
        assertEquals(256 to 128, read.width to read.height)
        listOf(null, "", "https://exemple.ch/a.png", "data:image/png;base64,####", "data:image/png;base64,AAAA").forEach { assertNull(smallPhoto(it)) }
    }

    @Test
    fun `an empty contact is not written, the same content has the same digest`() {
        assertTrue(PhoneContact().isEmpty)
        val one = PhoneContact(name = "Ann", phones = listOf(PhoneContact.Labeled("1")))
        assertEquals(one.hash(), one.copy().hash())
        assertTrue(one.hash() != one.copy(birthday = "--05-12").hash())
    }
}
