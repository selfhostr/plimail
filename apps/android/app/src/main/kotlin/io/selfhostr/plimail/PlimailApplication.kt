package io.selfhostr.plimail

import android.app.Application
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dagger.hilt.android.HiltAndroidApp
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.DeviceTokenRefresher
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.ui.UndoCenter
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
    lateinit var undo: UndoCenter

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onCreate() {
        super.onCreate()
        // Before the first frame: signed in or not, from the encrypted store.
        sessions.restore()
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
