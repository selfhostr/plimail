package io.selfhostr.plimail.feature.compose

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns

/** A picked document or photo as a [PickedFile]: its display name, size and type from the content resolver. */
internal fun Context.pickedFile(uri: Uri): PickedFile? {
    val resolver = contentResolver
    var name: String? = null
    var size: Long? = null
    runCatching {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val s = c.getColumnIndex(OpenableColumns.SIZE)
                if (n >= 0 && !c.isNull(n)) name = c.getString(n)
                if (s >= 0 && !c.isNull(s)) size = c.getLong(s)
            }
        }
    }
    val type = resolver.getType(uri) ?: "application/octet-stream"
    val fileName = name ?: uri.lastPathSegment?.substringAfterLast('/') ?: return null
    // Read again after a restart, for a message taken back (LocalDraftStore); not every app that gives a file allows it.
    runCatching { resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    return PickedFile(fileName, type, size, source = uri.toString()) { resolver.openInputStream(uri) ?: throw java.io.FileNotFoundException(uri.toString()) }
}
