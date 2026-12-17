package io.selfhostr.plimail.core.auth

import android.content.Context
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK

/**
 * What this phone can open the lock with, best first:
 * - [Strong]: a fingerprint or face the system trusts (class 3), bound to a Keystore key ([BiometricKeys]);
 * - [Weak]: only a class 2 biometric (the face unlock of many phones), offered with the phone's own screen lock
 *   as the fallback (`BIOMETRIC_WEAK | DEVICE_CREDENTIAL`), without a key;
 * - [None]: nothing enrolled, or no hardware: the PIN only, and Réglages hides the switch.
 */
enum class BiometricLevel { Strong, Weak, None }

object BiometricSupport {
    fun level(context: Context): BiometricLevel {
        val manager = BiometricManager.from(context)
        return level(manager.canAuthenticate(BIOMETRIC_STRONG), manager.canAuthenticate(BIOMETRIC_WEAK))
    }

    /**
     * The answers of `canAuthenticate(BIOMETRIC_STRONG)` and `canAuthenticate(BIOMETRIC_WEAK)`: only
     * `BIOMETRIC_SUCCESS` counts (not enrolled, no hardware, a security update needed: unavailable). The weak
     * level asks for a weak biometric itself, not for the screen lock alone, so a phone with only a code never
     * shows the switch.
     */
    fun level(strong: Int, weak: Int): BiometricLevel = when {
        strong == BiometricManager.BIOMETRIC_SUCCESS -> BiometricLevel.Strong
        weak == BiometricManager.BIOMETRIC_SUCCESS -> BiometricLevel.Weak
        else -> BiometricLevel.None
    }

    fun available(context: Context): Boolean = level(context) != BiometricLevel.None
}
