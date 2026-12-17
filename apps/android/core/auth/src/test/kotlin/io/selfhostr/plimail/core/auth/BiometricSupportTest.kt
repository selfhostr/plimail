package io.selfhostr.plimail.core.auth

import androidx.biometric.BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE
import androidx.biometric.BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED
import androidx.biometric.BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE
import androidx.biometric.BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED
import androidx.biometric.BiometricManager.BIOMETRIC_SUCCESS
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** What `BiometricManager.canAuthenticate` answers, mapped to what the lock offers. */
class BiometricSupportTest {
    @Test
    fun `a strong fingerprint or face is offered with its key`() {
        assertEquals(BiometricLevel.Strong, BiometricSupport.level(BIOMETRIC_SUCCESS, BIOMETRIC_SUCCESS))
    }

    @Test
    fun `a weak face only is offered with the phone's screen lock`() {
        assertEquals(BiometricLevel.Weak, BiometricSupport.level(BIOMETRIC_ERROR_NONE_ENROLLED, BIOMETRIC_SUCCESS))
        assertEquals(BiometricLevel.Weak, BiometricSupport.level(BIOMETRIC_ERROR_NO_HARDWARE, BIOMETRIC_SUCCESS))
    }

    @Test
    fun `nothing enrolled, no hardware or an update needed, not offered`() {
        for (code in listOf(BIOMETRIC_ERROR_NONE_ENROLLED, BIOMETRIC_ERROR_NO_HARDWARE, BIOMETRIC_ERROR_HW_UNAVAILABLE, BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED)) {
            assertEquals(BiometricLevel.None, BiometricSupport.level(code, code))
        }
    }
}
