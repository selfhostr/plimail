package io.selfhostr.plimail.core.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Whether the phone has a network at all. Online does not mean the server answers (a request still can fail);
 * offline means no request can succeed: the app says so and does not try to change anything.
 */
interface NetworkMonitor {
    val online: StateFlow<Boolean>
}

/**
 * The system's default network, with the `INTERNET` capability. Not `VALIDATED`: a self-hosted server on a
 * network without Google's connectivity check (a LAN, a VPN) is still reachable.
 */
@Singleton
class ConnectivityNetworkMonitor @Inject constructor(@ApplicationContext context: Context) : NetworkMonitor {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private val state = MutableStateFlow(manager.activeNetwork?.let(manager::getNetworkCapabilities).hasInternet())
    override val online: StateFlow<Boolean> = state.asStateFlow()

    /** The default network last described; a loss of another one (the Wi-Fi after the switch to mobile) is not ours. */
    private var current: Network? = null

    init {
        manager.registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = synchronized(this) {
                    current = network
                    state.value = capabilities.hasInternet()
                }

                override fun onLost(network: Network) = synchronized(this) {
                    if (current == null || current == network) {
                        current = null
                        state.value = false
                    }
                }
            },
        )
    }
}

private fun NetworkCapabilities?.hasInternet(): Boolean = this?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true

@Module
@InstallIn(SingletonComponent::class)
abstract class NetworkMonitorModule {
    @Binds
    abstract fun networkMonitor(monitor: ConnectivityNetworkMonitor): NetworkMonitor
}
