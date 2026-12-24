package io.selfhostr.plimail.core.auth

import android.annotation.SuppressLint
import android.content.Context
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec

/**
 * What the phone keeps to check the PIN without the server (specs/mobile-offline.md, « The lock without a
 * network »), written in one piece: a crash leaves the record of before or the one of after.
 */
data class PinRecord(
    /** The device sign-in it belongs to: a record of another one counts for nothing. */
    val device: String? = null,
    /** Tries not known to be right, the one being checked included. */
    val tries: Int = 0,
    /** The phone itself was checking the last try: found at a start, that check never ended. */
    val checking: Boolean = false,
    /** The verifier ([PinVerifier]) sealed by the Keystore key, base64; null: no PIN without the server. */
    val sealed: String? = null,
    /**
     * The `lockPinVersion` of `auth.me` the verifier goes with, always written and dropped with it; null: not known yet
     * (the PIN was just set here), or an older server that does not say it.
     */
    val version: String? = null,
)

/** Where the [PinRecord] is kept (private SharedPreferences in the app, out of the backups). */
interface PinStore {
    fun read(): PinRecord

    /** True once [record] is on the disk, flushed; false: [read] still gives the one before. */
    fun write(record: PinRecord): Boolean

    /** Forgets everything, also when the disk is too full to write. */
    fun erase() {
        write(PinRecord())
    }
}

class InMemoryPinStore(var record: PinRecord = PinRecord()) : PinStore {
    override fun read() = record
    override fun write(record: PinRecord): Boolean {
        this.record = record
        return true
    }
}

class SharedPreferencesPinStore(private val context: Context) : PinStore {
    // Asked for each time: [erase] may delete the file, and an instance kept would write the old values back.
    private val prefs get() = context.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    override fun read() = PinRecord(
        device = prefs.getString("device", null),
        tries = prefs.getInt("tries", 0),
        checking = prefs.getBoolean("checking", false),
        sealed = prefs.getString("sealed", null),
        version = prefs.getString("version", null),
    )

    // Committed: the file is written and synced, and its answer tells whether the try may go on.
    override fun write(record: PinRecord): Boolean {
        val before = read()
        if (commit(record)) return true
        // The preferences keep in memory what the disk refused: a try that never took place would count.
        commit(before)
        return false
    }

    override fun erase() = context.wipePreferences(NAME)

    @SuppressLint("ApplySharedPref")
    private fun commit(record: PinRecord): Boolean = prefs.edit()
        .putString("device", record.device)
        .putInt("tries", record.tries)
        .putBoolean("checking", record.checking)
        .putString("sealed", record.sealed)
        .putString("version", record.version)
        .commit()

    private companion object {
        const val NAME = "plimail.lock.pin"
    }
}

/** Empties the preferences [name]; a disk too full to write the empty file still lets the file go. */
@SuppressLint("ApplySharedPref")
internal fun Context.wipePreferences(name: String) {
    if (!getSharedPreferences(name, Context.MODE_PRIVATE).edit().clear().commit()) deleteSharedPreferences(name)
}

/** The salted slow hash of the PIN, the only trace of it on the phone. Never printed. */
@Serializable
internal class PinVerifier(val salt: String, val rounds: Int, val hash: String, val length: Int)

/** PBKDF2-HMAC-SHA256 of the digits of a PIN; the copy made here is wiped. */
internal fun pinHash(pin: String, salt: ByteArray, rounds: Int, bits: Int = 256): ByteArray {
    val chars = pin.toCharArray()
    val spec = PBEKeySpec(chars, salt, rounds, bits)
    try {
        return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
    } finally {
        spec.clearPassword()
        chars.fill('0')
    }
}

enum class PinCheck {
    Right,
    Wrong,

    /** No verifier, its key is lost, or the Keystore does not answer: only the server can tell. */
    Unknown,

    /** The disk refused to note that a check starts: it did not. */
    NotWritten,
}

/**
 * The PIN's verifier and the count of tries. [begin] writes a try to the disk before anyone checks it, so
 * killing the app between the two never gives a try back; only [accepted] (a server unlock, a right PIN)
 * clears the count. No clock is read: moving the phone's clock changes nothing.
 *
 * Slow ([check], [keep], [forgetIfOpens] run the hash): never on the main thread.
 */
class PinVault(
    private val store: PinStore,
    private val cipher: SessionCipher,
    private val rounds: Int = ROUNDS,
    private val random: SecureRandom = SecureRandom(),
) {
    /** Moves on when the PIN itself does ([clear]): work started before is not written after. */
    @Volatile
    var generation = 0
        private set

    private fun record(device: String): PinRecord = store.read().takeIf { it.device == device } ?: PinRecord(device)

    /**
     * Writes what must not stay as it was: a try known to be right (left on the disk, a fifth one would sign out at the
     * next start), a verifier that must go. The disk refusing, everything goes: no verifier, so no try without the server.
     */
    private fun settle(record: PinRecord) {
        if (!store.write(record)) store.erase()
    }

    /**
     * Counts a try, on the disk before it returns: its number, 1 to [MAX_TRIES], or null when it could not be
     * written (then nothing may be checked). Past the last (the app killed while the server was asked), it is the last again.
     */
    @Synchronized
    fun begin(device: String): Int? {
        val r = record(device)
        val n = r.tries.coerceIn(0, MAX_TRIES - 1) + 1
        return n.takeIf { store.write(r.copy(tries = n, checking = false)) }
    }

    /** Nobody checked the try numbered [n]: it does not count. The owner's fingerprint may have cleared it meanwhile. */
    @Synchronized
    fun uncount(device: String, n: Int) {
        val r = record(device)
        if (r.tries == n) store.write(r.copy(tries = n - 1, checking = false))
    }

    /** The server decided on the try the phone was checking: a restart has nothing to finish. */
    @Synchronized
    fun settled(device: String) {
        val r = record(device)
        if (r.checking) store.write(r.copy(checking = false))
    }

    /** The PIN was right, or a strong biometric said it is the owner. */
    @Synchronized
    fun accepted(device: String) {
        val r = record(device)
        if (r.tries != 0 || r.checking) settle(r.copy(tries = 0, checking = false))
    }

    /** The server refused a PIN this phone had accepted: the PIN changed elsewhere, and that was a wrong try. */
    @Synchronized
    fun refusedAfterAll(device: String) {
        generation++
        settle(PinRecord(device, tries = 1))
    }

    /** The fifth try is being checked here (found at a start: the app died, it stays a wrong one), and nothing cleared it. */
    @Synchronized
    fun spent(device: String): Boolean = record(device).let { it.checking && it.tries >= MAX_TRIES }

    /** The wrong tries since the last right one. */
    @Synchronized
    fun tries(device: String): Int = record(device).tries.coerceAtLeast(0)

    @Synchronized
    fun hasVerifier(device: String): Boolean = record(device).sealed != null

    /** Checks [pin] on the phone, for the try [begin] just counted. */
    fun check(device: String, pin: String): PinCheck {
        val sealed = sealed(device)
        val verifier = open(device, sealed) ?: return PinCheck.Unknown
        val noted = synchronized(this) {
            val r = record(device)
            // Signed out, or the PIN changed, meanwhile.
            if (r.sealed != sealed) return PinCheck.Unknown
            store.write(r.copy(checking = true))
        }
        if (!noted) return PinCheck.NotWritten
        return if (verifier.opens(pin)) PinCheck.Right else PinCheck.Wrong
    }

    /**
     * After the server accepted [pin]: its verifier, unless the one here is already this PIN's. A new one is written with
     * [version], read at that moment. True when the verifier here is this PIN's.
     */
    fun keep(device: String, pin: String, since: Int = generation, version: () -> String? = { null }): Boolean {
        val kept = open(device)
        if (kept != null && kept.rounds >= rounds && kept.opens(pin)) return true
        val salt = ByteArray(SALT_BYTES).also(random::nextBytes)
        val made = PinVerifier(base64(salt), rounds, base64(pinHash(pin, salt, rounds)), pin.length)
        val sealed = runCatching { base64(cipher.seal(json.encodeToString(PinVerifier.serializer(), made).encodeToByteArray())) }.getOrNull()
        // The Keystore refused: no PIN without the server. A verifier that opened was another PIN's: it goes; one
        // that could not be read may still be right.
        if (sealed == null && kept == null) return false
        // Read outside the lock: whoever answers takes this one the other way round.
        val goesWith = version().takeIf { sealed != null }
        synchronized(this) {
            if (since != generation) return false
            val next = record(device).copy(sealed = sealed, version = goesWith)
            // Not written, a verifier of another PIN must not stay either.
            if (kept != null) settle(next) else store.write(next)
            return record(device).sealed == sealed && sealed != null
        }
    }

    /** The server refused [pin]: a verifier that would accept it is of a PIN changed elsewhere. */
    fun forgetIfOpens(device: String, pin: String) {
        val sealed = sealed(device)
        if (open(device, sealed)?.opens(pin) == true) forget(device, sealed)
    }

    /** The server says the PIN has [length] digits: a verifier of another length is of a PIN changed elsewhere. */
    fun forgetUnlessLength(device: String, length: Int) {
        val sealed = sealed(device)
        val kept = open(device, sealed) ?: return
        if (kept.length != length) forget(device, sealed)
    }

    /** Only the verifier that was looked at: a new one may have come meanwhile. */
    @Synchronized
    private fun forget(device: String, sealed: String?) {
        val r = record(device)
        if (r.sealed == sealed) settle(r.withoutVerifier())
    }

    private fun PinRecord.withoutVerifier() = copy(sealed = null, version = null)

    /** The server accepted the PIN of this verifier, then said [version]: they go together. */
    @Synchronized
    fun bind(device: String, version: String) {
        val r = record(device)
        // Not written, the old version stays: at worst the verifier goes at the next look.
        if (r.sealed != null && r.version != version) store.write(r.copy(version = version))
    }

    /**
     * The server says [version]: a verifier of another one is of a PIN changed elsewhere. One that has none yet takes it,
     * unless [sure] is false (it could not be read when the server last accepted a PIN, maybe another).
     */
    @Synchronized
    fun match(device: String, version: String, sure: Boolean = true) {
        val r = record(device)
        when {
            r.sealed == null || r.version == version -> Unit
            r.version == null && sure -> bind(device, version)
            else -> settle(r.withoutVerifier())
        }
    }

    /**
     * The PIN is about to change on the server: its verifier leaves the disk first, since the answer may be lost, or the
     * app killed, once the change is made. Returns what was there, for [putBack] when nothing changed. The count stays.
     */
    @Synchronized
    fun setAside(device: String): PinRecord {
        generation++
        val r = record(device)
        if (r.sealed != null) settle(r.withoutVerifier())
        return r
    }

    /** [aside], from [setAside], holds the verifier of [pin]. */
    fun opens(device: String, aside: PinRecord, pin: String): Boolean = open(device, aside.sealed)?.opens(pin) == true

    @Synchronized
    fun putBack(device: String, aside: PinRecord, since: Int) {
        val r = record(device)
        if (since == generation && r.sealed == null) store.write(r.copy(sealed = aside.sealed, version = aside.version))
    }

    /** The PIN changed or went, or the session did: the verifier and the count go. */
    @Synchronized
    fun clear() {
        generation++
        if (store.read() != PinRecord()) store.erase()
    }

    @Synchronized
    private fun sealed(device: String): String? = record(device).sealed

    private fun open(device: String, sealed: String? = sealed(device)): PinVerifier? {
        if (sealed == null) return null
        return try {
            json.decodeFromString(PinVerifier.serializer(), cipher.open(Base64.getDecoder().decode(sealed)).decodeToString())
        } catch (e: SessionCorruptException) {
            lost(device, sealed)
        } catch (e: IllegalArgumentException) {
            lost(device, sealed)
        } catch (e: Exception) {
            // The Keystore is busy or not ready: the verifier stays for another time.
            null
        }
    }

    /** It will never open again (its key is gone): the PIN needs the server until the next unlock there. */
    @Synchronized
    private fun lost(device: String, sealed: String): PinVerifier? {
        val r = record(device)
        if (r.sealed == sealed) store.write(r.withoutVerifier())
        return null
    }

    private fun PinVerifier.opens(pin: String): Boolean {
        val decoder = Base64.getDecoder()
        return MessageDigest.isEqual(decoder.decode(hash), pinHash(pin, decoder.decode(salt), rounds))
    }

    private fun base64(bytes: ByteArray) = Base64.getEncoder().encodeToString(bytes)

    companion object {
        /** The least the rule allows (OWASP's figure for PBKDF2-HMAC-SHA256). */
        const val ROUNDS = 600_000
        const val MAX_TRIES = 5
        private const val SALT_BYTES = 16
        private val json = Json { ignoreUnknownKeys = true }

        /** For tests: nothing outlives the process. */
        fun inMemory(rounds: Int = ROUNDS) = PinVault(InMemoryPinStore(), SoftwareCipher(), rounds)
    }
}

/** For tests: AES-GCM under a key in memory; [lose] plays a Keystore key that is gone, [busy] one not ready. */
class SoftwareCipher : SessionCipher {
    private var key = newKey()
    var busy = false

    fun lose() {
        key = newKey()
    }

    private fun newKey() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    override fun seal(plain: ByteArray): ByteArray {
        check(!busy)
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key) }
        return c.iv + c.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray {
        check(!busy)
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, 12)) }
        return try {
            c.doFinal(sealed, 12, sealed.size - 12)
        } catch (e: javax.crypto.AEADBadTagException) {
            throw SessionCorruptException("bad tag", e)
        }
    }
}
