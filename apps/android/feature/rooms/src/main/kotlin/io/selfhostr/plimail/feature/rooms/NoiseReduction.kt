package io.selfhostr.plimail.feature.rooms

import android.content.Context
import androidx.core.content.edit
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton

/** The "noise reduction" switch of the calls, remembered on the device. On until the user turns it off. */
internal interface NoiseReductionStore {
    var enabled: Boolean
}

/** Kept in memory: the tests, and a manager made without a device. */
internal class MemoryNoiseReduction(override var enabled: Boolean = true) : NoiseReductionStore

@Singleton
internal class PrefsNoiseReduction @Inject constructor(@ApplicationContext private val context: Context) : NoiseReductionStore {
    private val prefs get() = context.getSharedPreferences("voice_rooms", Context.MODE_PRIVATE)

    override var enabled: Boolean
        get() = prefs.getBoolean(KEY, true)
        set(value) = prefs.edit { putBoolean(KEY, value) }

    private companion object {
        const val KEY = "noise_reduction"
    }
}
