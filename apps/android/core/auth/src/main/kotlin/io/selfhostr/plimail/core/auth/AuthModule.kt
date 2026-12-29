package io.selfhostr.plimail.core.auth

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import java.io.File
import java.time.Clock
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object AuthModule {
    @Provides
    @Singleton
    fun sessionStore(@ApplicationContext context: Context): SessionStore = KeystoreSessionStore(context)

    @Provides
    @Singleton
    fun endedNotice(@ApplicationContext context: Context): EndedNotice = SharedPreferencesEndedNotice(context)

    @Provides
    @Singleton
    fun lockPrefs(@ApplicationContext context: Context): LockPrefs = SharedPreferencesLockPrefs(context)

    /** The PIN's verifier, under a Keystore key of its own. */
    @Provides
    @Singleton
    fun pinVault(@ApplicationContext context: Context): PinVault =
        PinVault(SharedPreferencesPinStore(context), KeystoreSessionCipher("plimail.lock.pin"))

    /** Out of the backups (`data_extraction_rules.xml`), like all the files of the app. */
    @Provides
    @Singleton
    fun keptMoves(@ApplicationContext context: Context, sessions: SessionRepository): KeptMoves =
        KeptMoves(DiskMoveFiles(File(context.filesDir, "kept_moves")), owner = { sessions.state.value.shareOwner })

    @Provides
    fun clock(): Clock = Clock.systemUTC()

    @Provides
    fun uptime(): Uptime = Uptime { android.os.SystemClock.elapsedRealtime() }

    @Provides
    @Singleton
    fun biometricKeys(): BiometricKeys = KeystoreBiometricKeys()
}

/** Milliseconds since boot (`SystemClock.elapsedRealtime`): only goes forward, restarts at a reboot. */
fun interface Uptime {
    fun millis(): Long
}

/** The name the device is listed under in Réglages > Sécurité ("Google Pixel 8"). */
fun interface DeviceName {
    fun get(): String
}

@Module
@InstallIn(SingletonComponent::class)
object DeviceNameModule {
    @Provides
    fun deviceName(): DeviceName = DeviceName {
        val maker = android.os.Build.MANUFACTURER.orEmpty().replaceFirstChar { it.uppercase() }
        val model = android.os.Build.MODEL.orEmpty()
        (if (model.startsWith(maker, ignoreCase = true)) model else "$maker $model").trim().ifEmpty { "Android" }
    }
}
