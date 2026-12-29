package io.selfhostr.plimail.feature.mailread

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.MimeTypeMap
import androidx.activity.result.contract.ActivityResultContract
import androidx.core.content.FileProvider
import java.io.File

/** What became of a tap on a downloaded attachment. */
internal sealed interface OpenOutcome {
    /** Handed to the app chooser. */
    data object Chooser : OpenOutcome

    /** A PDF or a picture: Plimail shows it itself ([FilePreviewDialog]). */
    data class Preview(val kind: PreviewKind) : OpenOutcome

    /** No app opens (or shares) this file: the user is offered to save it in their files. */
    data object OfferSave : OpenOutcome
}

internal const val PDF_MIME = "application/pdf"

/** Types that say nothing of the file: its name's extension tells more. */
private val genericTypes = setOf(
    "application/octet-stream", "application/binary", "binary/octet-stream", "application/unknown",
    "application/x-download", "application/force-download", "application/download",
)

/** Old or wrong names of the PDF type that some mailers still send: no viewer registers for them. */
private val pdfAliases = setOf("application/x-pdf", "application/acrobat", "applications/vnd.pdf", "text/pdf", "text/x-pdf")

/** The common attachment extensions, so the type does not depend on the phone's own table. */
private val knownExtensions = mapOf(
    "pdf" to PDF_MIME,
    "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "png" to "image/png", "gif" to "image/gif", "webp" to "image/webp",
    "heic" to "image/heic", "txt" to "text/plain", "csv" to "text/csv", "ics" to "text/calendar", "vcf" to "text/vcard",
    "doc" to "application/msword", "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xls" to "application/vnd.ms-excel", "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "ppt" to "application/vnd.ms-powerpoint", "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "odt" to "application/vnd.oasis.opendocument.text", "ods" to "application/vnd.oasis.opendocument.spreadsheet",
    "zip" to "application/zip", "eml" to "message/rfc822", "mp3" to "audio/mpeg", "mp4" to "video/mp4",
)

/**
 * The type to open an attachment with: the one the mail gave, without its parameters, unless it is generic
 * (`application/octet-stream`) or a wrong name of PDF, where the file name decides. A PDF sent as
 * `application/octet-stream` then still finds the phone's PDF reader.
 */
internal fun attachmentMime(
    type: String,
    filename: String,
    fromExtension: (String) -> String? = { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) },
): String {
    val declared = type.substringBefore(';').trim().lowercase()
    if (declared in pdfAliases) return PDF_MIME
    if (declared.isNotEmpty() && '/' in declared && declared !in genericTypes) return declared
    val ext = filename.substringAfterLast('.', "").trim().lowercase()
    val byName = ext.takeIf { it.isNotEmpty() }?.let { knownExtensions[it] ?: fromExtension(it) }
    return byName ?: "application/octet-stream"
}

/** Where the FileProvider (declared in this module's manifest) serves the downloaded attachments. */
internal fun Context.attachmentUri(file: File): Uri = FileProvider.getUriForFile(this, "$packageName.attachments", file)

/**
 * Opens the downloaded [file]: a PDF or a picture in Plimail's own preview, any other, or any at all from the preview's
 * button for the other apps ([elsewhere]), or to [share] it, with `ACTION_VIEW` (`ACTION_SEND`) on its FileProvider
 * `content://` URI, with its type and a read grant, through the app chooser. When no app of the phone takes it, nothing is
 * started and it is offered to be saved.
 */
internal fun Context.openAttachment(
    file: File,
    type: String,
    share: Boolean = false,
    elsewhere: Boolean = false,
    uriFor: (File) -> Uri = { attachmentUri(it) },
): OpenOutcome {
    val mime = attachmentMime(type, file.name)
    if (!share && !elsewhere) previewKindOf(mime)?.let { return OpenOutcome.Preview(it) }
    val uri = try {
        uriFor(file)
    } catch (_: IllegalArgumentException) {
        return OpenOutcome.OfferSave
    }
    val target = if (share) {
        Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
    } else {
        Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
    }
    target.clipData = ClipData.newRawUri(file.name, uri)
    target.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    @Suppress("DEPRECATION")
    if (packageManager.queryIntentActivities(target, PackageManager.MATCH_DEFAULT_ONLY).isEmpty()) return OpenOutcome.OfferSave
    return try {
        startActivity(Intent.createChooser(target, file.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
        OpenOutcome.Chooser
    } catch (_: ActivityNotFoundException) {
        OpenOutcome.OfferSave
    }
}

/** What to save: the file's name and type, for the system's « Enregistrer sous » (`ACTION_CREATE_DOCUMENT`). */
internal data class SaveRequest(val name: String, val mime: String)

/** The system file picker that creates the document the attachment is copied into; no storage permission. */
internal class SaveAttachment : ActivityResultContract<SaveRequest, Uri?>() {
    override fun createIntent(context: Context, input: SaveRequest): Intent =
        Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(input.mime).putExtra(Intent.EXTRA_TITLE, input.name)

    override fun parseResult(resultCode: Int, intent: Intent?): Uri? = intent?.data.takeIf { resultCode == android.app.Activity.RESULT_OK }
}

/** Copies [file] into the document the user created; false when it could not be written. */
internal fun Context.copyAttachment(file: File, target: Uri): Boolean = try {
    val output = contentResolver.openOutputStream(target, "w") ?: throw java.io.IOException("No output stream")
    output.use { out -> file.inputStream().use { it.copyTo(out) } }
    true
} catch (e: Exception) {
    if (e is kotlinx.coroutines.CancellationException) throw e
    false
}
