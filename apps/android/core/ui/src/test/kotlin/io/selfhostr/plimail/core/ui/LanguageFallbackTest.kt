package io.selfhostr.plimail.core.ui

import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private fun undo() = RuntimeEnvironment.getApplication().getString(R.string.toast_undo)

/** A phone that speaks none of the app's four languages reads English. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LanguageFallbackTest {
    @Test
    @Config(qualifiers = "es-rES")
    fun `another language reads the English texts`() = assertEquals("Undo", undo())

    @Test
    @Config(qualifiers = "fr-rCH")
    fun `a French phone reads the French texts`() = assertEquals("Annuler", undo())

    @Test
    fun `dates, numbers and the server follow, in the phone's region`() {
        assertEquals(Locale.forLanguageTag("en-ES"), appLocale(Locale.forLanguageTag("es-ES")))
        assertEquals(Locale.forLanguageTag("en-US"), appLocale(Locale.forLanguageTag("es-US")))
        assertEquals(Locale.ENGLISH, appLocale(Locale.ROOT))
        for (tag in listOf("fr-CH", "en-GB", "de-AT", "it-IT")) assertEquals(Locale.forLanguageTag(tag), appLocale(Locale.forLanguageTag(tag)))
    }
}
