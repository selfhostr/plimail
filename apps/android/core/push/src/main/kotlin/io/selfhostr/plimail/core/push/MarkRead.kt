package io.selfhostr.plimail.core.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import dagger.hilt.android.AndroidEntryPoint
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.models.MailBulkDeleteRequest
import io.selfhostr.plimail.api.models.MailBulkReadRequest
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import javax.inject.Inject

/** « Marquer comme lu » of a new-mail notification: one `mail.bulkRead` on the message the push named. */
class MarkRead @Inject constructor(private val mail: MailApi) {
    /** True when the server marked the message; false when it did not (offline, signed out, message gone). */
    suspend fun run(messageId: String): Boolean = try {
        mail.mailBulkRead(MailBulkReadRequest(listOf(messageId), true)).bodyOrThrow()
        true
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }
}

/**
 * « Archiver » of a new-mail notification: one `mail.bulkArchive` on the message the push named. The server
 * answers 200 with the message missing from `archived` when the account has no archive folder, and that is
 * not an archive: the notification stays.
 */
class ArchiveMail @Inject constructor(private val mail: MailApi) {
    suspend fun run(messageId: String): Boolean = try {
        messageId in mail.mailBulkArchive(MailBulkDeleteRequest(ids = listOf(messageId))).bodyOrThrow().archived
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }
}

/**
 * The broadcast behind the notification's action. The notification goes away only once the server has
 * answered: a failed call leaves it, still unread, rather than hiding mail that was never marked.
 */
@AndroidEntryPoint
class MarkReadReceiver : BroadcastReceiver() {
    @Inject
    lateinit var markRead: MarkRead

    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(EXTRA_MESSAGE_ID)?.takeIf { it.isNotBlank() } ?: return
        val pending = goAsync()
        scope.launch {
            try {
                if (markRead.run(id)) {
                    NewMailNotifier.cancel(NotificationManagerCompat.from(context), id)
                }
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val EXTRA_MESSAGE_ID = "io.selfhostr.plimail.extra.MARK_READ_MESSAGE_ID"
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }
}

/** The broadcast behind « Archiver »: same rule as [MarkReadReceiver], the notification goes only on the server's word. */
@AndroidEntryPoint
class ArchiveReceiver : BroadcastReceiver() {
    @Inject
    lateinit var archive: ArchiveMail

    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(EXTRA_MESSAGE_ID)?.takeIf { it.isNotBlank() } ?: return
        val pending = goAsync()
        scope.launch {
            try {
                if (archive.run(id)) {
                    NewMailNotifier.cancel(NotificationManagerCompat.from(context), id)
                }
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val EXTRA_MESSAGE_ID = "io.selfhostr.plimail.extra.ARCHIVE_MESSAGE_ID"
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }
}
