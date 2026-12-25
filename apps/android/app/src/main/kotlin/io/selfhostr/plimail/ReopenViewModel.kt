package io.selfhostr.plimail

import androidx.lifecycle.ViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.feature.compose.HeldReopen
import io.selfhostr.plimail.feature.compose.SendWatcher
import kotlinx.coroutines.flow.SharedFlow
import javax.inject.Inject

/** The drafts a tap on « Rouvrir » (the notice of a send that did not go through) asks the navigation to open. */
@HiltViewModel
class ReopenViewModel @Inject constructor(sends: SendWatcher) : ViewModel() {
    val drafts: SharedFlow<HeldReopen> = sends.reopens
}
