package io.selfhostr.plimail.core.auth

import android.content.Context
import androidx.core.content.edit

/**
 * What the app lock keeps on the phone, in plain preferences: none of it is a secret (only the PIN's
 * length is here, to fill the dots and send it at the last digit; its verifier is in [PinVault]). Cleared at sign-out.
 */
interface LockPrefs {
    /** `hasLockPin` of `auth.me`, as last seen. */
    var hasPin: Boolean

    /** The `autoLockMinutes` preference of the server: 0 (never), 1, 5, 15 or 30. */
    var autoLockMinutes: Int

    /** Known once the PIN was set or typed right on this phone; null for a PIN set on the web. */
    var pinLength: Int?

    /** Réglages > Verrouillage > biometric unlock, a convenience of this phone on top of the PIN. */
    var biometric: Boolean

    /**
     * The biometric unlock is the weak kind ([BiometricLevel.Weak]: a class 2 face, or the phone's screen lock),
     * with no Keystore key behind it; false for the strong kind, bound to its key.
     */
    var biometricWeak: Boolean

    /**
     * The strong biometric unlock was on and waits for the PIN: its key is gone (a finger or a face added on the phone,
     * an update of Android) or is not to be trusted. The next accepted PIN makes another. [biometric] is false meanwhile.
     */
    var biometricWaits: Boolean

    /** When the app went to the background (epoch ms), to lock on its return even after the process died. */
    var backgroundAt: Long?

    /** The time since boot when it went to the background, against a wall clock set back by hand. */
    var backgroundUptime: Long?

    /** Locked and not unlocked yet: a restart does not open the app. */
    var locked: Boolean

    /** The user asked to sign out: written first, so that a process killed on the way finishes it at its next start. */
    var signingOut: Boolean

    /** The server has said, since the sign-in, whether there is a PIN and after how long to lock. */
    var known: Boolean

    fun clear()
}

class InMemoryLockPrefs : LockPrefs {
    override var hasPin = false
    override var autoLockMinutes = 0
    override var pinLength: Int? = null
    override var biometric = false
    override var biometricWeak = false
    override var biometricWaits = false
    override var backgroundAt: Long? = null
    override var backgroundUptime: Long? = null
    override var locked = false
    override var signingOut = false
    override var known = false
    override fun clear() {
        hasPin = false
        autoLockMinutes = 0
        pinLength = null
        biometric = false
        biometricWeak = false
        biometricWaits = false
        backgroundAt = null
        backgroundUptime = null
        locked = false
        signingOut = false
        known = false
    }
}

class SharedPreferencesLockPrefs(private val context: Context) : LockPrefs {
    // Asked for each time: [clear] may delete the file.
    private val prefs get() = context.getSharedPreferences("plimail.lock", Context.MODE_PRIVATE)

    override var hasPin: Boolean
        get() = prefs.getBoolean("hasPin", false)
        set(v) = prefs.edit { putBoolean("hasPin", v) }
    override var autoLockMinutes: Int
        get() = prefs.getInt("autoLockMinutes", 0)
        set(v) = prefs.edit { putInt("autoLockMinutes", v) }
    override var pinLength: Int?
        get() = prefs.getInt("pinLength", 0).takeIf { it > 0 }
        set(v) = prefs.edit { if (v == null) remove("pinLength") else putInt("pinLength", v) }
    override var biometric: Boolean
        get() = prefs.getBoolean("biometric", false)
        set(v) = prefs.edit { putBoolean("biometric", v) }
    override var biometricWeak: Boolean
        get() = prefs.getBoolean("biometricWeak", false)
        set(v) = prefs.edit { putBoolean("biometricWeak", v) }
    override var biometricWaits: Boolean
        get() = prefs.getBoolean("biometricWaits", false)
        set(v) = prefs.edit { putBoolean("biometricWaits", v) }
    override var backgroundAt: Long?
        get() = prefs.getLong("backgroundAt", 0).takeIf { it > 0 }
        // Committed at once, as [locked]: the process may be killed right after it goes to the background.
        set(v) = prefs.edit(commit = true) { if (v == null) remove("backgroundAt") else putLong("backgroundAt", v) }
    override var backgroundUptime: Long?
        get() = prefs.getLong("backgroundUptime", -1).takeIf { it >= 0 }
        set(v) = prefs.edit(commit = true) { if (v == null) remove("backgroundUptime") else putLong("backgroundUptime", v) }
    override var locked: Boolean
        get() = prefs.getBoolean("locked", false)
        // Committed at once: the process may die right after the app goes to the background.
        set(v) = prefs.edit(commit = true) { putBoolean("locked", v) }
    override var signingOut: Boolean
        get() = prefs.getBoolean("signingOut", false)
        set(v) = prefs.edit(commit = true) { putBoolean("signingOut", v) }
    override var known: Boolean
        get() = prefs.getBoolean("known", false)
        set(v) = prefs.edit { putBoolean("known", v) }

    override fun clear() = context.wipePreferences("plimail.lock")
}
