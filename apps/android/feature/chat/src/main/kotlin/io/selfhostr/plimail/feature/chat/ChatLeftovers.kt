package io.selfhostr.plimail.feature.chat

import android.content.Context
import dagger.hilt.android.qualifiers.ApplicationContext
import io.selfhostr.plimail.core.network.PictureCache
import io.selfhostr.plimail.core.ui.ChatFocus
import io.selfhostr.plimail.core.ui.NoticeKind
import io.selfhostr.plimail.core.ui.Notices
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.inject.Inject

/**
 * What the phone holds of a conversation that was deleted or left ([RecentChats.gone]), outside its screens: its
 * notification, its cached pictures and files, a text on its way to it. The sharing shortcut is the app's.
 */
class ChatLeftovers @Inject internal constructor(
    @ApplicationContext private val context: Context,
    private val recents: RecentChats,
    private val media: ChatMedia,
    private val pictures: PictureCache,
) {
    fun follow(scope: CoroutineScope) {
        // Listening at once: nothing said from here on is missed.
        scope.launch(start = CoroutineStart.UNDISPATCHED) { recents.gone.collect { clear(it) } }
    }

    private suspend fun clear(id: String) {
        Notices.cancel(context, NoticeKind.Chat, ChatFocus.notificationTag(id), ChatFocus.NOTIFICATION_ID)
        ChatCarriedDrafts.take(id)
        withContext(Dispatchers.IO) {
            // A file that cannot be deleted goes with the cache at sign-out; the next conversation is still cleared.
            runCatching { media.forget(id) }
            runCatching { pictures.forgetConversation(id) }
        }
    }
}
