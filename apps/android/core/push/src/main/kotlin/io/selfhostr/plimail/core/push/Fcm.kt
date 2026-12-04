package io.selfhostr.plimail.core.push

import android.content.Context
import com.google.android.gms.tasks.Task
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** The FCM token of this install, when the app was built with a Firebase project. */
interface FcmTokens {
    /** False in a build without `plimail.fcm.*`: no FCM, no native push. */
    val available: Boolean

    /** The current token; turns on FCM's own token refresh ([onNewToken][PlimailMessagingService.onNewToken]). */
    suspend fun token(): String

    /** Drops the token (nothing can reach this install any more) and stops the refresh. */
    suspend fun delete()
}

/** FCM could not give a token (no Google Play services, offline at the first start). */
class FcmUnavailableException(cause: Throwable?) : Exception("FCM token unavailable", cause)

/**
 * Firebase set up by hand from the Gradle properties, never from a google-services.json: the build works
 * without them, and Firebase's own start-up provider is removed from the manifest.
 */
object PushFirebase {
    fun options(): FirebaseOptions? {
        val values = listOf(BuildConfig.FCM_PROJECT_ID, BuildConfig.FCM_APPLICATION_ID, BuildConfig.FCM_API_KEY, BuildConfig.FCM_SENDER_ID)
        if (values.any { it.isBlank() }) return null
        return FirebaseOptions.Builder()
            .setProjectId(BuildConfig.FCM_PROJECT_ID)
            .setApplicationId(BuildConfig.FCM_APPLICATION_ID)
            .setApiKey(BuildConfig.FCM_API_KEY)
            .setGcmSenderId(BuildConfig.FCM_SENDER_ID)
            .build()
    }

    /** In `Application.onCreate`. False (and nothing started) without a Firebase project. */
    fun initialize(context: Context): Boolean {
        val options = options() ?: return false
        if (FirebaseApp.getApps(context).isEmpty()) FirebaseApp.initializeApp(context, options)
        return true
    }
}

class FirebaseFcmTokens(private val context: Context) : FcmTokens {
    // Read each time: Hilt may build this before Application.onCreate has initialised Firebase.
    override val available: Boolean get() = FirebaseApp.getApps(context).isNotEmpty()

    override suspend fun token(): String {
        val messaging = FirebaseMessaging.getInstance()
        // Off in the manifest until the user turns push on: no token, no Firebase traffic before that.
        messaging.isAutoInitEnabled = true
        return try {
            messaging.token.await() ?: throw FcmUnavailableException(null)
        } catch (e: FcmUnavailableException) {
            throw e
        } catch (e: Exception) {
            throw FcmUnavailableException(e)
        }
    }

    override suspend fun delete() {
        val messaging = FirebaseMessaging.getInstance()
        messaging.isAutoInitEnabled = false
        messaging.deleteToken().await()
    }
}

private suspend fun <T> Task<T>.await(): T? = suspendCancellableCoroutine { cont ->
    addOnCompleteListener { task ->
        val error = task.exception
        if (error != null) cont.resumeWithException(error)
        else if (task.isCanceled) cont.cancel()
        else cont.resume(task.result)
    }
}
