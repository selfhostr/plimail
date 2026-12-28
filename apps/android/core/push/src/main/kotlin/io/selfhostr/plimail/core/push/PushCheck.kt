package io.selfhostr.plimail.core.push

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CancellationException
import java.util.concurrent.TimeUnit

@EntryPoint
@InstallIn(SingletonComponent::class)
interface PushCheckEntryPoint {
    fun registrar(): PushRegistrar
}

/**
 * [PushRegistrar.refresh] without the app being opened: a phone gone silent is just the one nobody opens the app on. It
 * looks at what the phone knows every few hours, and asks the network only when something is due.
 */
object PushCheck {
    private const val NAME = "push-check"
    private const val EVERY_HOURS = 6L

    /** Called by the application with each change of the session: only someone signed in has a registration. */
    fun follow(context: Context, signedIn: Boolean) {
        val work = WorkManager.getInstance(context)
        if (!signedIn) {
            work.cancelUniqueWork(NAME)
            return
        }
        val request = PeriodicWorkRequestBuilder<PushCheckWorker>(EVERY_HOURS, TimeUnit.HOURS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        work.enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }
}

/** Always a success: what could not be done waits for the next pass, never for a retry. */
class PushCheckWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        try {
            EntryPointAccessors.fromApplication(applicationContext, PushCheckEntryPoint::class.java).registrar().refresh()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("PushCheck", "push: the registration could not be checked (${e.javaClass.simpleName})")
        }
        return Result.success()
    }
}
