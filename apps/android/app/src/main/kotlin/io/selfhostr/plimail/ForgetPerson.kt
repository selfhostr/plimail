package io.selfhostr.plimail

import android.app.NotificationManager
import android.content.Context
import android.util.Log
import dagger.hilt.android.qualifiers.ApplicationContext
import io.selfhostr.plimail.feature.contacts.ContactNotices
import io.selfhostr.plimail.feature.contacts.phone.PhoneContacts
import io.selfhostr.plimail.feature.agenda.AgendaNotices
import io.selfhostr.plimail.core.network.UnfinishedMoves
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.MoveResumer
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.designsystem.DecorationSource
import io.selfhostr.plimail.core.network.PictureCache
import io.selfhostr.plimail.core.push.PushRegistrar
import io.selfhostr.plimail.core.ui.SecretClipboard
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.agenda.AgendaOpenRequests
import io.selfhostr.plimail.feature.agenda.AgendaViewStore
import io.selfhostr.plimail.feature.agenda.AlarmReminderScheduler
import io.selfhostr.plimail.feature.chat.RecentChats
import io.selfhostr.plimail.feature.chat.ShareWork
import io.selfhostr.plimail.feature.compose.RecipientCache
import io.selfhostr.plimail.feature.compose.SendWatcher
import io.selfhostr.plimail.feature.compose.scheduled.ScheduledSends
import io.selfhostr.plimail.feature.maillist.RecentSearches
import io.selfhostr.plimail.feature.maillist.data.FaviconCache
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.widgets.AgendaWidgets
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.inject.Inject

/**
 * The one place that forgets the person who leaves: signed out by themselves or refused by the server, with a screen or
 * without, or another account in their place. Whatever the app keeps about someone outside the database goes here; a new
 * store is added here, and `ForgetPersonTest` looks through the app's folders for what is left.
 *
 * What stays on purpose: the choices of the phone that name nobody (theme, clock, grouping, noise reduction, hidden widgets,
 * the calendars a widget shows, by id), and what other apps shared, which waits a day for its own account
 * ([ShareWork.follow]), and what was deleted in one place and is not made in the other yet ([KeptMoves]), which waits for the
 * same person: a sign-out the user asks for erases both ([AppLock.leave]), and somebody else signing in the second.
 */
class ForgetPerson @Inject constructor(
    @ApplicationContext private val context: Context,
    private val appLock: AppLock,
    private val mail: MailRepository,
    private val push: PushRegistrar,
    private val reminders: AlarmReminderScheduler,
    private val agenda: AgendaViewStore,
    private val agendaRequests: AgendaOpenRequests,
    private val recipients: RecipientCache,
    private val searches: RecentSearches,
    private val recentChats: RecentChats,
    private val decorations: DecorationSource,
    private val favicons: FaviconCache,
    private val undo: UndoCenter,
    private val clipboard: SecretClipboard,
    private val sends: SendWatcher,
    private val scheduled: ScheduledSends,
    private val moves: UnfinishedMoves,
    private val agendaNotices: AgendaNotices,
    private val contactNotices: ContactNotices,
    private val keptMoves: KeptMoves,
    private val resumer: MoveResumer,
    private val phoneContacts: PhoneContacts,
) {
    /** Follows the session for the whole app. Called once by the application, on the main thread, before any screen. */
    fun follow(auth: StateFlow<AuthState>, scope: CoroutineScope) {
        scope.launch {
            var owner: String? = null
            auth.collect { state ->
                val next = state.shareOwner
                // Before anything of theirs is read or shown.
                if (next != null) keptMoves.signedIn(next)
                if (state is AuthState.SignedOut) {
                    // Its lock at once: the next person signs in without it.
                    appLock.reset()
                    launch { forget() }
                } else if (owner != null && next != null && next != owner) {
                    appLock.reset()
                    launch { appLock.sync() }
                    // The mail follows the account by itself (MailRepository.belongsTo).
                    launch { forget(signedOut = false) }
                }
                owner = next ?: owner
            }
        }
    }

    /** Every step runs whatever becomes of the others; what the next screen could show goes first, the network last. */
    suspend fun forget(signedOut: Boolean = true): Unit = coroutineScope {
        // First: what they were saving never goes to the next account.
        step("moves") {
            moves.forget()
            // Still kept after a refused session; whoever signs in next is told by the resumer.
            if (signedOut) {
                resumer.forget()
                keptMoves.leave()
            }
        }
        step("notices") {
            agendaNotices.forget()
            contactNotices.forget()
        }
        if (signedOut) launch { step("mail") { mail.clear() } }
        // The other apps and the incoming calls show them: gone from the phone too, without holding back what follows.
        launch { step("phone contacts") { phoneContacts.turnOff() } }
        step("undo") { undo.forget() }
        // A held send being asked about would tell the next person which mail it was.
        step("sends") { sends.forget() }
        step("scheduled mails") { scheduled.forget() }
        step("chat") { recentChats.clear() }
        // The pictures and files of the chat with them.
        step("chat pictures") { decorations.reset() }
        step("senders' icons") { favicons.clear() }
        step("agenda") {
            agendaRequests.forget()
            agenda.later = emptyMap()
        }
        step("searches") { searches.save(emptyList()) }
        step("recipients") { recipients.clear() }
        step("clipboard") { clipboard.forget() }
        withContext(Dispatchers.IO) {
            step("reminders") { reminders.forget() }
            step("notifications") { cancelNotifications() }
            step("shortcuts") { ShareShortcuts.apply(context, ShortcutPlan.Remove) }
            // Attachments opened, voice notes: all of it can be made again. Not the folder of the pictures, which is open: the
            // mail's erase empties it (PictureCache.clear), and without its files it would keep nothing until the next start.
            step("cache") { context.cacheDir.listFiles()?.forEach { if (it.name != PictureCache.FOLDER) it.deleteRecursively() } }
            step("widgets") { AgendaWidgets.forget(context) }
            step("push") { push.forget() }
            // One that was being shown meanwhile.
            step("notifications") { cancelNotifications() }
        }
    }

    /** All but those of the shares: they name nobody, and one says that shares wait for their account. */
    private fun cancelNotifications() {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.activeNotifications.filterNot { ShareWork.isNotice(it.tag, it.id) }.forEach { manager.cancel(it.tag, it.id) }
    }

    private suspend fun step(what: String, block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("ForgetPerson", "$what could not be forgotten (${e.javaClass.simpleName})")
        }
    }
}
