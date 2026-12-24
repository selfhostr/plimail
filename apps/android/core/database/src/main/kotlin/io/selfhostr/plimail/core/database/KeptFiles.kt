package io.selfhostr.plimail.core.database

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

/**
 * The files beside the database: the kept attachments ([root], private and never in a backup), the copies made to open
 * them in other apps ([copies], the FileProvider's folder) and the mark of an erase that is not finished ([erasing]).
 */
internal class KeptFiles(private val root: File, private val copies: File, private val erasing: File) {
    constructor(context: Context, name: String) : this(
        File(context.noBackupFilesDir, "$name.attachments"),
        File(context.cacheDir, COPIES),
        File(context.noBackupFilesDir, "$name.erasing"),
    )

    fun of(messageId: String, part: String) = File(root, key(messageId, part))

    fun partial(messageId: String, part: String): PartialFile {
        root.mkdirs()
        val key = key(messageId, part)
        return PartialFile(File(root, "$key.part"), File(root, "$key.etag"))
    }

    fun delete(messageId: String, part: String) {
        of(messageId, part).delete()
        partial(messageId, part).delete()
    }

    /** Deletes every file that is not of [kept] (message and part); what is still coming in stays a day. */
    fun sweep(kept: Set<Pair<String, String>>, now: Long) {
        val keys = kept.mapTo(HashSet()) { (id, part) -> key(id, part) }
        root.listFiles()?.forEach { file ->
            val coming = file.extension in setOf("part", "etag") && now - file.lastModified() < DAY_MS
            if (file.name !in keys && !coming) file.delete()
        }
        val opened = kept.mapTo(HashSet()) { (id, part) -> "$id/$part" }
        copies.listFiles()?.forEach { message ->
            message.listFiles()?.forEach { part ->
                // The copy of a kept file is made again when needed; a file only downloaded has no other copy here.
                val life = if ("${message.name}/${part.name}" in opened) DAY_MS else 30 * DAY_MS
                if (part.walk().filter { it.isFile }.all { now - it.lastModified() > life }) part.deleteRecursively()
            }
            if (message.list()?.isEmpty() == true) message.delete()
        }
    }

    /** On disk before anything is erased, so that an erase cut short is known at the next start. */
    fun markErasing() {
        erasing.parentFile?.mkdirs()
        FileOutputStream(erasing).use { it.fd.sync() }
    }

    fun erased() {
        erasing.delete()
    }

    val erasePending: Boolean get() = erasing.exists()

    fun clear() {
        root.deleteRecursively()
        copies.deleteRecursively()
    }

    private fun key(messageId: String, part: String): String =
        MessageDigest.getInstance("SHA-256").digest("$messageId/$part".toByteArray()).joinToString("") { "%02x".format(it) }

    companion object {
        const val COPIES = "attachments"
        const val DAY_MS = 24L * 60 * 60 * 1000
    }
}
