package io.selfhostr.plimail

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.BadParcelableException
import android.os.Bundle
import android.os.Parcel
import android.os.Parcelable
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.feature.widgets.AgendaWidgetConfigureActivity
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Stands for a class only the other app has: reading it back throws, as the system does. */
internal class Unreadable : Parcelable {
    override fun describeContents() = 0
    override fun writeToParcel(dest: Parcel, flags: Int) = Unit

    companion object {
        @JvmField
        val CREATOR = object : Parcelable.Creator<Unreadable> {
            override fun createFromParcel(source: Parcel): Unreadable = throw BadParcelableException("not a class of this app")
            override fun newArray(size: Int): Array<Unreadable?> = arrayOfNulls(size)
        }
    }
}

/** The doors open to every app stay closed, and the process alive, when their intent cannot be read. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class UnreadableExtrasTest {
    /** As it arrives from another process: still packed. */
    private fun Intent.unreadable(key: String) = apply {
        val parcel = Parcel.obtain()
        parcel.writeBundle(Bundle().apply { putParcelable(key, Unreadable()) })
        parcel.setDataPosition(0)
        replaceExtras(parcel.readBundle(Unreadable::class.java.classLoader))
        parcel.recycle()
    }

    @Test
    fun `reading such an extra throws`() {
        assertThrows(BadParcelableException::class.java) { Intent().unreadable("x").getStringArrayExtra("x") }
    }

    @Test
    fun `a mailto link with one opens nothing`() {
        val link = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:a@b.ch")).unreadable(Intent.EXTRA_EMAIL)
        assertTrue(Robolectric.buildActivity(MailtoEntryActivity::class.java, link).create().get().isFinishing)
        assertNull(shadowOf(ApplicationProvider.getApplicationContext<Application>()).nextStartedActivity)
    }

    @Test
    fun `the settings of a widget with one close`() {
        // Until Android 12 reading any extra unpacks them all, and throws: played here, this Android unpacks one by one.
        val settings = object : Intent() {
            override fun getExtras(): Bundle = throw BadParcelableException("not a class of this app")
        }
        assertTrue(Robolectric.buildActivity(AgendaWidgetConfigureActivity::class.java, settings).create().get().isFinishing)
    }
}
