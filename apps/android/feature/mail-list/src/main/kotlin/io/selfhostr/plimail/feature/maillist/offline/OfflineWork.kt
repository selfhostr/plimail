package io.selfhostr.plimail.feature.maillist.offline

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.Binds
import dagger.Module
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.network.AppOnScreen
import io.selfhostr.plimail.core.network.BackgroundPass
import io.selfhostr.plimail.core.network.NetworkMonitor
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton

/** The phone's network, battery and storage. */
@Singleton
class PhoneConditions @Inject constructor(
    @ApplicationContext private val context: Context,
    private val network: NetworkMonitor,
    private val screen: AppOnScreen,
) : DeviceConditions {
    override fun now(): Conditions {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        val metered = connectivity.isActiveNetworkMetered
        return Conditions(
            online = network.online.value,
            foreground = screen.now,
            metered = metered,
            dataSaver = metered && connectivity.restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
            batteryLow = batteryLow(),
            freeBytes = context.noBackupFilesDir.usableSpace,
        )
    }

    /** As the system says it, or its battery saver is on; never while the phone charges. */
    private fun batteryLow(): Boolean {
        val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        if (battery != null && battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0) return false
        if (context.getSystemService(PowerManager::class.java).isPowerSaveMode) return true
        val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        return level >= 0 && scale > 0 && level * 100 / scale <= LOW_PERCENT
    }

    private companion object {
        const val LOW_PERCENT = 15
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface OfflineModule {
    @Binds
    fun conditions(impl: PhoneConditions): DeviceConditions
}

@EntryPoint
@InstallIn(SingletonComponent::class)
internal interface OfflineEntryPoint {
    fun offline(): OfflineMail
    fun mail(): MailRepository
    fun sessions(): SessionRepository
    fun others(): Set<@JvmSuppressWildcards BackgroundPass>
}

/**
 * When the mail is kept in the background: on a new-mail push, when the app leaves the screen before the end, and every
 * hour or so. Ordinary work, without a foreground service or a notification: the system decides when, and stops it when
 * it likes; what is missing is asked at the next one.
 */
object OfflineWork {
    private const val NOW = "offline-mail-now"
    private const val REST = "offline-mail-rest"
    private const val PERIODIC = "offline-mail"
    private const val EVERY_HOURS = 1L

    private fun deps(context: Context) = EntryPointAccessors.fromApplication(context.applicationContext, OfflineEntryPoint::class.java)

    /** Follows the session for the whole app: whose mail this is, the periodic work, and the erase at a sign-out. */
    fun follow(context: Context, auth: StateFlow<AuthState>, scope: CoroutineScope) {
        val app = context.applicationContext
        scope.launch(Dispatchers.Default) {
            // Not at each new token of the same session.
            auth.map { if (it is AuthState.Unavailable) null else it.shareOwner.orEmpty() }.distinctUntilChanged().collect { owner ->
                when {
                    // The session is there, only unreadable for now: nothing is concluded from it.
                    owner == null -> Unit
                    owner.isEmpty() -> {
                        cancel(app)
                        // Also when no screen is there to do it (refused in the background).
                        deps(app).mail().clear()
                    }
                    else -> {
                        deps(app).mail().belongsTo(owner)
                        schedule(app)
                    }
                }
            }
        }
    }

    internal fun schedule(context: Context) {
        val request = PeriodicWorkRequestBuilder<OfflineMailWorker>(EVERY_HOURS, TimeUnit.HOURS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build())
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, request)
    }

    /** One pass as soon as the system allows it. */
    fun now(context: Context) {
        val request = OneTimeWorkRequestBuilder<OfflineMailWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            // Before Android 12 an expedited work is a foreground service with a notification: ordinary there.
            .apply { if (Build.VERSION.SDK_INT >= 31) setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST) }
            .build()
        // Ten pushes are one work: the one that waits or runs looks again before it ends (OfflineMailWorker).
        WorkManager.getInstance(context).enqueueUniqueWork(NOW, ExistingWorkPolicy.KEEP, request)
    }

    /** A new-mail push. */
    fun newMail(context: Context) {
        deps(context).offline().newMail()
        now(context)
    }

    private fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(NOW)
        WorkManager.getInstance(context).cancelUniqueWork(REST)
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
    }

    /** The app left the screen: what it did not finish goes on, when the system allows it. */
    fun leftScreen(context: Context) {
        if (deps(context).offline().unfinished) rest(context)
    }

    /** Never expedited: a long download would use up the little the system grants, which new mail and shares need. */
    internal fun rest(context: Context) {
        val request = OneTimeWorkRequestBuilder<OfflineMailWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build())
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(REST, ExistingWorkPolicy.KEEP, request)
    }
}

/** One pass of [OfflineMail]. Always a success: a pass that could not is done by the next one, never by a retry. */
class OfflineMailWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        try {
            val deps = EntryPointAccessors.fromApplication(applicationContext, OfflineEntryPoint::class.java)
            val offline = deps.offline()
            offline.pass(relist = true)
            // A push while it ran; more than that waits for the next work.
            repeat(MORE) { if (offline.newMailWaits) offline.pass() }
            // The server refused the session: erased before the system may end the process, not only by [OfflineWork.follow].
            if (deps.sessions().state.value is AuthState.SignedOut) deps.mail().clear() else deps.others().forEach { it.run() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("OfflineMail", "offline: background pass failed (${e.javaClass.simpleName})")
        }
        return Result.success()
    }

    private companion object {
        const val MORE = 3
    }
}
