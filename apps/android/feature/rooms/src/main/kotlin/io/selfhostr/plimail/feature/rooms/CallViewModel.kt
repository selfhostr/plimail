package io.selfhostr.plimail.feature.rooms

import android.content.Intent
import androidx.lifecycle.ViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.StateFlow
import javax.inject.Inject

/** The call screen's view of the [CallManager]: the call itself outlives this ViewModel. */
@HiltViewModel
internal class CallViewModel @Inject constructor(val manager: CallManager) : ViewModel() {
    val state: StateFlow<CallState> = manager.state

    fun join(roomId: String, roomName: String, micAllowed: Boolean) = manager.join(roomId, roomName, micAllowed)
    fun leave() = manager.leave()
    fun toggleMic() = manager.toggleMic()
    fun toggleDeafen() = manager.toggleDeafen()
    fun micGranted() = manager.micPermissionGranted()
    fun micDenied() = manager.micDenied()
    fun selectRoute(kind: RouteKind) = manager.selectRoute(kind)
    fun setNoiseReduction(on: Boolean) = manager.setNoiseReduction(on)
    fun startShare(grant: Intent) = manager.startShare(grant)
    fun shareDenied() = manager.shareDenied()
    fun stopShare() = manager.stopShare()
    fun setVolume(identity: String, volume: Float) = manager.setVolume(identity, volume)
    fun mute(identity: String) = manager.mute(identity)
    fun remove(identity: String) = manager.remove(identity)
    fun dismissNotice() = manager.dismissNotice()
    fun notificationsOff() = manager.notificationsOff()
}
