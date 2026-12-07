package io.selfhostr.plimail.core.testing

import io.selfhostr.plimail.core.network.NetworkMonitor
import kotlinx.coroutines.flow.MutableStateFlow

/** A network the test turns off and on. */
class TestNetwork(online: Boolean = true) : NetworkMonitor {
    override val online = MutableStateFlow(online)
}
