package io.selfhostr.plimail.feature.contacts.phone

import android.util.AtomicFile
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.IOException

/**
 * What the app remembers of the contacts it shows in the phone; there is a file while the setting is on, none when it is off.
 * No name and no number: ids, and digests to know what changed.
 */
@Serializable
internal data class PhoneContactsFile(
    /** Whose contacts these are (`shareOwner`): with anyone else signed in, they go. */
    val owner: String,
    /** The name of the phone's account that carries them. */
    val account: String,
    /** The address books left out; a new one shows by itself. */
    val hidden: Set<String> = emptySet(),
    val written: Map<String, Written> = emptyMap(),
    /** The end of the last whole pass (epoch ms). */
    val lastPass: Long = 0,
) {
    /** [stamp]: what the server's list said of it. All null: about to be written, maybe there already. */
    @Serializable
    data class Written(val stamp: String? = null, val hash: String? = null, val rawId: Long? = null)
}

internal class PhoneContactsStore(folder: File) {
    private val file = AtomicFile(File(folder, "phone-contacts.json"))

    /** Null when the setting is off, or when the file cannot be read: the contacts then go rather than stay unwatched. */
    fun read(): PhoneContactsFile? = try {
        json.decodeFromString<PhoneContactsFile>(file.readFully().decodeToString())
    } catch (_: IOException) {
        null
    } catch (_: SerializationException) {
        null
    }

    fun write(value: PhoneContactsFile) {
        val out = file.startWrite()
        try {
            out.write(json.encodeToString(value).encodeToByteArray())
            file.finishWrite(out)
        } catch (e: IOException) {
            file.failWrite(out)
            throw e
        }
    }

    fun delete() = file.delete()

    private companion object {
        val json = Json { ignoreUnknownKeys = true }
    }
}
