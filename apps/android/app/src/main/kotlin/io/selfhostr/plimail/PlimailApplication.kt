package io.selfhostr.plimail

import android.app.Application
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dagger.hilt.android.HiltAndroidApp
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.DeviceTokenRefresher
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.push.PushFirebase
import io.selfhostr.plimail.core.push.PushRegistrar
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.chat.RecentChats
import io.selfhostr.plimail.feature.chat.ShareWork
import io.selfhostr.plimail.feature.widgets.AgendaWidgets
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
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
    lateinit var push: PushRegistrar

    @Inject
    lateinit var undo: UndoCenter

    @Inject
    lateinit var recentChats: RecentChats

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onCreate() {
        super.onCreate()
        // Push only in a build with a Firebase project (plimail.fcm.*); before a push can wake the app.
        PushFirebase.initialize(this)
        // Before the first frame: signed in or not, from the encrypted store.
        sessions.restore()
        // Before anything reads the session: a sign-out, or a fifth wrong PIN, that a kill cut short.
        appLock.finishInterrupted()
        // Signed out in any way, with a screen or without (a dead token seen by a worker): the PIN's verifier goes at once.
        // Signed in here: the account may have a PIN already, known before the first time the user leaves.
        scope.launch {
            var signedOut = false
            sessions.state.collect {
                if (it is AuthState.SignedOut) appLock.reset()
                if (it is AuthState.SignedIn && signedOut) launch { appLock.sync() }
                signedOut = it is AuthState.SignedOut
            }
        }
        // The agenda widgets: emptied at sign-out, read again at sign-in.
        AgendaWidgets.follow(this, sessions.state, scope)
        // What other apps shared: at a sign-out it waits for the same account, never seen nor sent by another; and the direct share.
        ShareWork.follow(this, sessions.state, scope)
        ShareShortcuts.follow(this, sessions, appLock, push, recentChats, scope)
        // The whole app (not one screen, not a rotation) going to the background and back.
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    sessions.retryIfUnavailable()
                    appLock.onForeground()
                    scope.launch {
                        refresher.refreshIfDue()
                        appLock.sync()
                    }
                    // A token FCM rotated while the app was not running, or a registration left unfinished.
                    scope.launch { runCatching { push.refresh() } }
                    // What the app may have changed in the agenda, on the home screen.
                    AgendaWidgets.refresh(this@PlimailApplication)
                    ShareWork.resume(this@PlimailApplication)
                }

                override fun onStop(owner: LifecycleOwner) {
                    appLock.onBackground()
                    // A held archive or trash goes now: the process may not live to the end of its window.
                    undo.flush()
                }
            },
        )
    }
}
