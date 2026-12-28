package io.selfhostr.plimail.feature.chat

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import dagger.Binds
import dagger.Module
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.ui.NoticeKind
import io.selfhostr.plimail.core.ui.Notices
import io.selfhostr.plimail.core.ui.share.ShareStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.util.concurrent.TimeUnit
import javax.inject.Inject

private const val ITEM_ID = "share"

/** Starts and stops the sending of a shared item, kept apart for the tests. */
internal interface ShareScheduler {
    /** [again]: at once, without the wait before the next try. */
    fun send(id: String, again: Boolean = false)

    fun cancel(id: String)
}

internal class WorkShareScheduler @Inject constructor(@ApplicationContext private val context: Context) : ShareScheduler {
    override fun send(id: String, again: Boolean) = ShareWork.send(context, id, again)

    override fun cancel(id: String) = ShareWork.cancel(context, id)
}

@Module
@InstallIn(SingletonComponent::class)
internal interface ShareWorkModule {
    @Binds
    fun scheduler(impl: WorkShareScheduler): ShareScheduler
}

@EntryPoint
@InstallIn(SingletonComponent::class)
internal interface ShareEntryPoint {
    fun sender(): ShareSender
    fun progress(): ShareProgress
    fun sessions(): SessionRepository
}

/** The background work of a share: its sending, which survives the app being closed, and its end after a day. */
object ShareWork {
    private const val RETRY_SECONDS = 30L

    private fun name(id: String) = "share-send-$id"

    internal fun send(context: Context, id: String, again: Boolean) {
        val request = OneTimeWorkRequestBuilder<ShareSendWorker>()
            .setInputData(workDataOf(ITEM_ID to id))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.LINEAR, RETRY_SECONDS, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(name(id), if (again) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP, request)
    }

    internal fun cancel(context: Context, id: String) {
        WorkManager.getInstance(context).cancelUniqueWork(name(id))
        ShareNotices.cancel(context, id)
    }

    /** The copies of [id] are deleted a day from now, whatever became of it. */
    fun expireLater(context: Context, id: String) {
        val request = OneTimeWorkRequestBuilder<ShareExpiryWorker>()
            .setInitialDelay(ShareStore.LIFE_MS + 60_000, TimeUnit.MILLISECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork("share-expiry-$id", ExistingWorkPolicy.KEEP, request)
    }

    /** The copy of [id] ended after its screen was gone: the user is called back to choose where it goes. */
    fun ready(context: Context, id: String) = ShareNotices.ready(context, id)

    /** Whether a notification is one of the shares'. */
    fun isNotice(tag: String?, id: Int): Boolean = ShareNotices.isOne(tag, id)

    /** The share screen opens on [id]. */
    fun shown(context: Context, id: String) = ShareNotices.cancel(context, id)

    internal fun sweep(context: Context) {
        ShareStore.of(context).sweep().forEach {
            cancel(context, it.id)
            ShareNotices.failed(context, it.id)
        }
    }

    /**
     * Follows the session for the whole app. When it ends by itself, the shares wait for the same account to come back, a day at
     * most, and a notification says so; signed in, its shares go on. Called once by the application.
     */
    fun follow(context: Context, auth: StateFlow<AuthState>, scope: CoroutineScope) {
        val app = context.applicationContext
        sweep(app)
        scope.launch {
            followShares(auth, ShareStore.of(app), onStop = { cancel(app, it) }, onHeld = { ShareNotices.held(app) }) {
                ShareNotices.cancelHeld(app)
                resume(app)
            }
        }
        scope.launch { ShareStore.of(app).lost.collect { if (it) ShareNotices.lost(app) else ShareNotices.cancelLost(app) } }
        scope.launch { ShareStore.of(app).erased.collect { cancel(app, it) } }
        scope.launch {
            // Shared while signed in, even with the app locked: this account's.
            ShareStore.of(app).items.collect { items -> if (items.any { it.owner == null }) auth.value.shareOwner?.let(ShareStore.of(app)::signedIn) }
        }
    }

    /** The app is in front: what waits for its next try goes now, and a work the system lost is started again. */
    fun resume(context: Context) {
        sweep(context)
        val deps = EntryPointAccessors.fromApplication(context, ShareEntryPoint::class.java)
        val sending = deps.progress().sent.value
        val owner = deps.sessions().state.value.shareOwner ?: return
        ShareStore.of(context).items.value.filter { it.owner == owner }.forEach { item ->
            val out = item.outgoing ?: return@forEach
            if (out.failure == null) send(context, item.id, again = out.waiting && item.id !in sending)
        }
    }
}

/** The session's side of [ShareWork.follow]: [onStop] for each share no longer sent, [onHeld] when some wait for a sign-in. */
internal suspend fun followShares(auth: StateFlow<AuthState>, store: ShareStore, onStop: (String) -> Unit, onHeld: () -> Unit, onSignedIn: () -> Unit) {
    var unreadable = false
    var owner: String? = null
    auth.collect { state ->
        when (state) {
            is AuthState.Unavailable -> unreadable = true
            is AuthState.SignedOut -> {
                if (unreadable) store.dropUnowned()
                unreadable = false
                val sending = store.items.value.filter { it.outgoing != null }
                store.signedOut()
                // Said once, when it ends: not at each start of a signed out app. After a sign-out the user chose nothing
                // is left to say (ShareStore.erase).
                if (store.waiting(owner) > 0) onHeld()
                sending.forEach { onStop(it.id) }
                owner = null
            }
            is AuthState.SignedIn -> {
                unreadable = false
                val next = state.session.shareOwner
                if (owner != null && owner != next) store.signedOut()
                owner = next
                store.signedIn(next)
                onSignedIn()
            }
        }
    }
}

/** Sends one shared item ([ShareSender]) and says so in a notification. */
class ShareSendWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val context = applicationContext
        val id = inputData.getString(ITEM_ID) ?: return Result.success()
        val item = ShareStore.of(context).item(id) ?: return Result.success()
        if (item.bytes >= LONG_BYTES) goForeground(id) else ShareNotices.sending(context, id)
        val outcome = try {
            EntryPointAccessors.fromApplication(context, ShareEntryPoint::class.java).sender().send(id)
        } catch (e: kotlinx.coroutines.CancellationException) {
            // Stopped by the system (it starts again by itself) or cancelled by the user.
            ShareNotices.cancel(context, id)
            throw e
        }
        return when (outcome) {
            ShareOutcome.Done -> Result.success().also { ShareNotices.cancel(context, id) }
            ShareOutcome.Held -> Result.success().also { ShareNotices.cancel(context, id) }
            ShareOutcome.Retry -> Result.retry().also { ShareNotices.waiting(context, id) }
            ShareOutcome.Failed, ShareOutcome.Expired -> Result.success().also { ShareNotices.failed(context, id) }
        }
    }

    /**
     * A long upload in a foreground service (type dataSync), which the system does not stop after ten minutes. It can say
     * no: the app is in the background (Android 12), or used its six hours of the day (Android 15). The share then goes on
     * as ordinary work. Stopped in the middle either way, [ShareSender] counts the cut upload and ends by saying the file
     * is too large for this connection.
     */
    private suspend fun goForeground(id: String) {
        try {
            setForeground(ShareNotices.foreground(applicationContext, id))
        } catch (e: kotlinx.coroutines.CancellationException) {
            // Also an IllegalStateException, but this one is the end of the work.
            throw e
        } catch (_: IllegalStateException) {
            ShareNotices.sending(applicationContext, id)
        }
    }

    private companion object {
        /** Below, even a poor connection ends within ordinary work's ten minutes. */
        const val LONG_BYTES = 2L * 1024 * 1024
    }
}

/** Deletes the shares older than a day. */
class ShareExpiryWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        ShareWork.sweep(applicationContext)
        return Result.success()
    }
}

/** The notifications of a share on its way. They name no conversation and no file, whatever the preview setting. */
internal object ShareNotices {
    private const val CHANNEL = "share_sending"
    private const val NOTICE_ID = 5

    private const val HELD = "share-held"
    private const val LOST = "share-lost"

    /** A foreground notification has a number and no tag: far from the other numbers of the app, one per share. */
    private const val FOREGROUND_ID = 0x5A0000

    private fun tag(id: String) = "share:$id"

    fun isOne(tag: String?, id: Int): Boolean = tag?.startsWith("share:") == true || (tag == null && id in FOREGROUND_ID..FOREGROUND_ID + 0xFFFF)

    fun foreground(context: Context, id: String): ForegroundInfo {
        val notification = build(context, CHANNEL, android.R.drawable.stat_sys_upload, R.string.share_notice_sending) { setOngoing(true).setProgress(0, 0, true) }
        val number = FOREGROUND_ID + (id.hashCode() and 0xFFFF)
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(number, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) else ForegroundInfo(number, notification)
    }

    /** The session ended with shares not sent yet. */
    fun held(context: Context) =
        post(context, HELD, NoticeKind.Chat.channelId, android.R.drawable.stat_notify_error, R.string.share_notice_held) { setAutoCancel(true) }

    fun cancelHeld(context: Context) = cancel(context, HELD)

    fun ready(context: Context, id: String) =
        post(context, id, NoticeKind.Chat.channelId, android.R.drawable.stat_sys_upload_done, R.string.share_notice_ready) { setAutoCancel(true) }

    fun lost(context: Context) =
        post(context, LOST, NoticeKind.Chat.channelId, android.R.drawable.stat_notify_error, R.string.share_lost) { setAutoCancel(true).setOnlyAlertOnce(true) }

    fun cancelLost(context: Context) = cancel(context, LOST)

    fun sending(context: Context, id: String) =
        post(context, id, CHANNEL, android.R.drawable.stat_sys_upload, R.string.share_notice_sending) { setOngoing(true).setProgress(0, 0, true) }

    fun waiting(context: Context, id: String) =
        post(context, id, CHANNEL, android.R.drawable.stat_sys_upload_done, R.string.share_notice_waiting) { setAutoCancel(true) }

    fun failed(context: Context, id: String) {
        post(context, id, NoticeKind.Chat.channelId, android.R.drawable.stat_notify_error, R.string.share_notice_failed) { setAutoCancel(true) }
    }

    fun cancel(context: Context, id: String) = NotificationManagerCompat.from(context).cancel(tag(id), NOTICE_ID)

    // The permission is checked just below (lint cannot follow the early return) and a refusal in between is caught.
    @android.annotation.SuppressLint("MissingPermission")
    private fun post(context: Context, id: String, channel: String, icon: Int, text: Int, more: NotificationCompat.Builder.() -> Unit) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        try {
            NotificationManagerCompat.from(context).notify(tag(id), NOTICE_ID, build(context, channel, icon, text, more))
        } catch (_: SecurityException) {
            // The permission was taken back between the check and here.
        }
    }

    private fun build(context: Context, channel: String, icon: Int, text: Int, more: NotificationCompat.Builder.() -> Unit): Notification {
        if (channel != CHANNEL) {
            Notices.ensureChannel(context, NoticeKind.Chat)
        } else {
            context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
                NotificationChannel(CHANNEL, context.getString(R.string.share_channel), NotificationManager.IMPORTANCE_LOW),
            )
        }
        val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            it.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            PendingIntent.getActivity(context, NOTICE_ID, it, PendingIntent.FLAG_IMMUTABLE)
        }
        return Notices.style(context, NoticeKind.Chat, NotificationCompat.Builder(context, channel))
            .setSmallIcon(icon)
            .setContentTitle(context.getString(text))
            .setGroup("share")
            .setContentIntent(open)
            .apply(more)
            .build()
    }
}
