package io.selfhostr.plimail

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.createBitmap
import androidx.core.graphics.drawable.IconCompat
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.push.EXTRA_OPEN_CHAT_ID
import io.selfhostr.plimail.core.push.EXTRA_OPEN_CHAT_NAME
import io.selfhostr.plimail.core.push.NotificationPreview
import io.selfhostr.plimail.core.push.PushRegistrar
import io.selfhostr.plimail.core.ui.OwnEntry
import io.selfhostr.plimail.feature.chat.RecentChat
import io.selfhostr.plimail.feature.chat.RecentChats
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

/** What becomes of the conversations in the system's share sheet. */
internal sealed interface ShortcutPlan {
    /** Not known yet (the app just started): what is there stays. */
    data object Keep : ShortcutPlan
    data object Remove : ShortcutPlan
    data class Publish(val chats: List<RecentChat>) : ShortcutPlan
}

/**
 * The names of the conversations leave the app only for someone signed in, without a code on the app, and who does not
 * hide the content of the notifications ([preview] null: not read yet).
 */
internal fun shortcutPlan(auth: AuthState, hasPin: Boolean, preview: NotificationPreview?, chats: List<RecentChat>?): ShortcutPlan = when {
    auth is AuthState.Unavailable -> ShortcutPlan.Keep
    auth is AuthState.SignedOut || hasPin || preview == NotificationPreview.Hidden -> ShortcutPlan.Remove
    preview == null || chats == null -> ShortcutPlan.Keep
    else -> ShortcutPlan.Publish(chats)
}

/** The last conversations as sharing shortcuts, offered by the system above the apps (res/xml/share_targets.xml). */
internal object ShareShortcuts {
    /** As in share_targets.xml. */
    const val CATEGORY = "io.selfhostr.plimail.category.SHARE_TARGET"

    /** Follows the session, the lock, the preview setting and the list of conversations ([ForgetPerson] empties it). Called once by the application. */
    fun follow(context: Context, sessions: SessionRepository, lock: AppLock, push: PushRegistrar, recents: RecentChats, scope: CoroutineScope) {
        val app = context.applicationContext
        // Before the plan below, on the same thread: a name taken away must not come back.
        renew(app)
        scope.launch {
            combine(sessions.state, lock.settings, push.previewChoice, recents.chats) { auth, settings, preview, chats ->
                shortcutPlan(auth, settings.hasPin, preview, chats)
            }.distinctUntilChanged().collect { apply(app, it) }
        }
        scope.launch { recents.gone.collect { forget(app, it) } }
    }

    /** A conversation deleted or left: not proposed any more, and one pinned on the home screen no longer opens it. */
    fun forget(context: Context, conversationId: String) {
        runCatching {
            ShortcutManagerCompat.removeDynamicShortcuts(context, listOf(conversationId))
            val pinned = ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_PINNED).any { it.id == conversationId }
            if (pinned) ShortcutManagerCompat.disableShortcuts(context, listOf(conversationId), context.getString(R.string.share_shortcut_off))
        }
    }

    /**
     * The shortcuts an earlier version made name MainActivity, which no longer reads what to open: made again, at the
     * first start after the update (ReminderReceiver is called then), so that a tap opens the conversation as before.
     */
    fun renew(context: Context) {
        runCatching {
            val old = ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_PINNED or ShortcutManagerCompat.FLAG_MATCH_DYNAMIC)
                .filter { it.isEnabled && !OwnEntry.isOwn(it.intent) }
            if (old.isNotEmpty()) ShortcutManagerCompat.updateShortcuts(context, old.map { shortcut(context, RecentChat(it.id, it.shortLabel.toString()), it.rank) })
        }
    }

    fun apply(context: Context, plan: ShortcutPlan) {
        // The launcher can be missing or busy (a locked profile): the share sheet then simply has no conversation.
        runCatching {
            when (plan) {
                ShortcutPlan.Keep -> Unit
                ShortcutPlan.Remove -> {
                    ShortcutManagerCompat.removeAllDynamicShortcuts(context)
                    // One the user pinned on the home screen cannot be taken away, only made nameless and useless.
                    val pinned = ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_PINNED).map { it.id }
                    val neutral = context.getString(R.string.share_shortcut_name)
                    runCatching { ShortcutManagerCompat.updateShortcuts(context, pinned.map { shortcut(context, RecentChat(it, neutral), 0) }) }
                    if (pinned.isNotEmpty()) ShortcutManagerCompat.disableShortcuts(context, pinned, context.getString(R.string.share_shortcut_off))
                }
                is ShortcutPlan.Publish -> {
                    val shortcuts = plan.chats.take(ShortcutManagerCompat.getMaxShortcutCountPerActivity(context)).mapIndexed { i, chat -> shortcut(context, chat, i) }
                    ShortcutManagerCompat.enableShortcuts(context, shortcuts)
                    ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
                }
            }
        }
    }

    private fun shortcut(context: Context, chat: RecentChat, rank: Int): ShortcutInfoCompat {
        val name = chat.name.ifBlank { context.getString(R.string.app_name) }
        // Tapped from the launcher, it opens the conversation as a notification does; from the share sheet, the system
        // starts ShareEntryActivity with the shortcut's id.
        val open = OwnEntry.intent(context)
            .putExtra(EXTRA_OPEN_CHAT_ID, chat.id)
            .putExtra(EXTRA_OPEN_CHAT_NAME, chat.name)
        return ShortcutInfoCompat.Builder(context, chat.id)
            .setShortLabel(name)
            .setCategories(setOf(CATEGORY))
            .setIcon(IconCompat.createWithAdaptiveBitmap(initial(name)))
            .setIntent(open)
            .setRank(rank)
            .build()
    }

    /** The initial on the chat's blue: no photo of anyone is given to the system. */
    private fun initial(name: String): Bitmap {
        val side = 216
        val bitmap = createBitmap(side, side)
        val canvas = Canvas(bitmap)
        canvas.drawColor(0xFF2563EB.toInt())
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = side * 0.32f
            textAlign = Paint.Align.CENTER
            typeface = Typeface.DEFAULT_BOLD
        }
        val letter = name.firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "#"
        canvas.drawText(letter, side / 2f, side / 2f - (paint.descent() + paint.ascent()) / 2f, paint)
        return bitmap
    }
}
