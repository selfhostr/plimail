package io.selfhostr.plimail.core.auth

import android.content.Context
import androidx.biometric.BiometricManager

/** A fingerprint or face the system trusts (class 3, "strong") is enrolled on this phone. */
object BiometricSupport {

    fun available(context: Context): Boolean =
        BiometricManager.from(context).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
}
