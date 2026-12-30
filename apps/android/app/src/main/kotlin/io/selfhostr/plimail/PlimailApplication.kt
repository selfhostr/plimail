package io.selfhostr.plimail

import android.app.Application
import android.content.Context
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.HiltAndroidApp
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.DeviceTokenRefresher
import io.selfhostr.plimail.core.auth.MoveResumer
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.network.AppOnScreen
import io.selfhostr.plimail.core.network.MailNews
import io.selfhostr.plimail.core.network.PushedMail
import io.selfhostr.plimail.core.network.PictureCache
import io.selfhostr.plimail.core.push.NewMailListener
import io.selfhostr.plimail.core.push.PushCheck
import io.selfhostr.plimail.core.push.PushFirebase
import io.selfhostr.plimail.core.push.PushRegistrar
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.compose.SendWatcher
import io.selfhostr.plimail.feature.compose.scheduled.ScheduledSends
import io.selfhostr.plimail.feature.chat.ChatLeftovers
import io.selfhostr.plimail.feature.chat.RecentChats
import io.selfhostr.plimail.feature.chat.ShareWork
import io.selfhostr.plimail.feature.contacts.phone.PhoneContactsWork
import io.selfhostr.plimail.feature.maillist.offline.OfflineWork
import io.selfhostr.plimail.feature.widgets.AgendaWidgets
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltAndroidApp
class PlimailApplication : Application() {
    @Inject
    lateinit var sessions: SessionRepository

    @Inject
    lateinit var appLock: AppLock

    @Inject
    lateinit var refresher: DeviceTokenRefresher

    @Inject
    lateinit var screen: AppOnScreen

    @Inject
    lateinit var push: PushRegistrar

    @Inject
    lateinit var undo: UndoCenter

    @Inject
    lateinit var sends: SendWatcher

    @Inject
    lateinit var scheduled: ScheduledSends

    @Inject
    lateinit var recentChats: RecentChats

    @Inject
    lateinit var chatLeftovers: ChatLeftovers

    @Inject
    lateinit var pictures: PictureCache

    @Inject
    lateinit var forgetPerson: ForgetPerson

    @Inject
    lateinit var moves: MoveResumer

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var takingBack: Job? = null

    override fun onCreate() {
        super.onCreate()
        // Push only in a build with a Firebase project (plimail.fcm.*); before a push can wake the app.
        PushFirebase.initialize(this)
        // What an earlier version kept of the avatar decorations leaves the phone.
        scope.launch(Dispatchers.IO) { runCatching { pictures.forgetDecorations() } }
        // Before the first frame: signed in or not, from the encrypted store.
        sessions.restore()
        // Before anything reads the session: a sign-out, or a fifth wrong PIN, that a kill cut short.
        appLock.finishInterrupted()
        // Signed out in any way, with a screen or without (a dead token seen by a worker): all that is theirs goes at once.
        forgetPerson.follow(sessions.state, scope)
        // What was being moved when the app ended, or the session: nothing before the lock is open.
        moves.follow(scope)
        // Signed in here: the account may have a PIN already, known before the first time the user leaves.
        scope.launch {
            var signedOut = false
            sessions.state.collect {
                if (it is AuthState.SignedIn && signedOut) launch { appLock.sync() }
                signedOut = it is AuthState.SignedOut
            }
        }
        // The push registration, looked after without the app being opened. Nothing is concluded from a session not readable now.
        scope.launch { sessions.state.collect { if (it !is AuthState.Unavailable) PushCheck.follow(this@PlimailApplication, it is AuthState.SignedIn) } }
        // The agenda widgets: read again at sign-in.
        AgendaWidgets.follow(this, sessions.state, scope)
        // The recent mail kept on the phone: in the background too, and erased with the session.
        OfflineWork.follow(this, sessions.state, scope)
        // The contacts shown in the phone, for who asked for it.
        PhoneContactsWork.follow(this, sessions.state, scope)
        // What other apps shared: at a sign-out it waits for the same account, never seen nor sent by another; and the direct share.
        ShareWork.follow(this, sessions.state, scope)
        ShareShortcuts.follow(this, sessions, appLock, push, recentChats, scope)
        // A conversation deleted or left: its notification and what was kept of it go.
        chatLeftovers.follow(scope)
        // What a long wait ended in while nobody looked is kept, and told at the next opening.
        undo.visible = { screen.now }
        // The whole app (not one screen, not a rotation) going to the background and back.
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    // First: only from here on may the token be renewed.
                    screen.now = true
                    undo.tellMissed()
                    // The sends a process that ended left held, and the ones that ended while the app was away.
                    if (sessions.state.value is AuthState.SignedIn) sends.resume()
                    sessions.retryIfUnavailable()
                    appLock.onForeground()
                    moves.onScreen(true)
                    // A mail that was being put back in the drafts when the app ended: nothing before the lock is open.
                    takingBack?.cancel()
                    takingBack = scope.launch {
                        appLock.locked.first { !it }
                        if (sessions.state.first { it !is AuthState.Unavailable } is AuthState.SignedIn && screen.now && !appLock.locked.value) scheduled.resume()
                    }
                    scope.launch {
                        refresher.refreshIfDue()
                        appLock.sync()
                    }
                    // A token FCM rotated while the app was not running, or a registration left unfinished.
                    scope.launch { runCatching { push.refresh() } }
                    // What the app may have changed in the agenda, on the home screen.
                    AgendaWidgets.refresh(this@PlimailApplication)
                    ShareWork.resume(this@PlimailApplication)
                    PhoneContactsWork.resume(this@PlimailApplication, scope)
                }

                override fun onStop(owner: LifecycleOwner) {
                    appLock.onBackground()
                    // A held archive or trash goes now: the process may not live to the end of its window.
                    undo.flush()
                    screen.now = false
                    moves.onScreen(false)
                    OfflineWork.leftScreen(this@PlimailApplication)
                }
            },
        )
    }
}

/** A new-mail push also brings the mail itself to the phone, for when there is no network, and tells the open list. */
@Module
@InstallIn(SingletonComponent::class)
object NewMailModule {
    @Provides
    fun newMailListener(@ApplicationContext context: Context, pushed: PushedMail): NewMailListener = NewMailListener {
        pushed.tell(MailNews.Arrived(it.accountId, it.folder, listOf(it.messageId), all = it.count == 1))
        OfflineWork.newMail(context)
    }
}
