package io.selfhostr.plimail.feature.mailread

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File

/** Opening a downloaded attachment: the right type, a read-only content URI, the chooser, or Plimail's own fallback. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AttachmentOpenerTest {
    private val app = RuntimeEnvironment.getApplication()
    private val file = File(app.cacheDir, "attachments/m1/2/Plan-salle-2.pdf").apply {
        parentFile!!.mkdirs()
        writeBytes("%PDF-1.4\n".toByteArray())
    }
    private val uri = Uri.parse("content://${app.packageName}.attachments/attachments/m1/2/Plan-salle-2.pdf")

    private fun installViewer(mime: String) {
        val component = ComponentName("org.example.reader", "org.example.reader.ViewActivity")
        val pm = shadowOf(app.packageManager)
        pm.addActivityIfNotPresent(component)
        pm.addIntentFilterForActivity(
            component,
            IntentFilter(Intent.ACTION_VIEW).apply {
                addCategory(Intent.CATEGORY_DEFAULT)
                addDataScheme("content")
                addDataType(mime)
            },
        )
    }

    @Test
    fun `the type comes from the name when the mail's is generic or a wrong PDF name`() {
        val none: (String) -> String? = { null }
        assertEquals(PDF_MIME, attachmentMime("application/octet-stream", "Facture.PDF", none))
        assertEquals(PDF_MIME, attachmentMime("", "facture.pdf", none))
        assertEquals(PDF_MIME, attachmentMime("application/x-pdf; name=\"f.pdf\"", "f", none))
        assertEquals(PDF_MIME, attachmentMime("Application/PDF; name=x.pdf", "x", none))
        assertEquals("image/jpeg", attachmentMime("image/jpeg", "photo.bin", none))
        assertEquals("application/octet-stream", attachmentMime("application/octet-stream", "archive.xyz", none))
        assertEquals("application/x-thing", attachmentMime("application/octet-stream", "a.thing") { "application/x-thing" })
    }

    @Test
    fun `from its preview a PDF opens through the chooser, as a read-only content URI with its type`() {
        installViewer(PDF_MIME)
        val outcome = app.openAttachment(file, "application/octet-stream", elsewhere = true) { uri }
        assertEquals(OpenOutcome.Chooser, outcome)

        val chooser = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        @Suppress("DEPRECATION")
        val view = chooser.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)!!
        assertEquals(Intent.ACTION_VIEW, view.action)
        assertEquals(uri, view.data)
        assertEquals(PDF_MIME, view.type)
        assertTrue(view.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
        assertEquals(0, view.flags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        assertEquals(uri, view.clipData!!.getItemAt(0).uri)
        assertTrue(chooser.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    }

    @Test
    fun `a PDF or a picture is shown in Plimail, nothing is started`() {
        installViewer(PDF_MIME)
        assertEquals(OpenOutcome.Preview(PreviewKind.Pdf), app.openAttachment(file, PDF_MIME) { uri })
        assertEquals(OpenOutcome.Preview(PreviewKind.Picture), app.openAttachment(File(file.parentFile, "Lac.JPG"), "application/octet-stream") { uri })
        assertNull(shadowOf(app).nextStartedActivity)
    }

    @Test
    fun `another file no app opens is offered to be saved`() {
        installViewer(PDF_MIME)
        val doc = File(file.parentFile, "Notes.xyz").apply { writeText("x") }
        val outcome = app.openAttachment(doc, "application/octet-stream") { Uri.parse("content://a/b/Notes.xyz") }
        assertEquals(OpenOutcome.OfferSave, outcome)
        assertNull(shadowOf(app).nextStartedActivity)
    }

    @Test
    fun `saving asks the system for a document with the file's name and type, then copies the bytes`() {
        val intent = SaveAttachment().createIntent(app, SaveRequest("Plan-salle-2.pdf", PDF_MIME))
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, intent.action)
        assertEquals(PDF_MIME, intent.type)
        assertEquals("Plan-salle-2.pdf", intent.getStringExtra(Intent.EXTRA_TITLE))

        val target = Uri.parse("content://com.android.externalstorage.documents/document/primary%3APlan-salle-2.pdf")
        val written = java.io.ByteArrayOutputStream()
        shadowOf(app.contentResolver).registerOutputStream(target, written)
        assertTrue(app.copyAttachment(file, target))
        assertEquals("%PDF-1.4\n", written.toString(Charsets.UTF_8.name()))
    }
}
