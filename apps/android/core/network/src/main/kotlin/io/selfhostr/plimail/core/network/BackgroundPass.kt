package io.selfhostr.plimail.core.network

import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.Multibinds

/** What another module does each time the app works in the background (`OfflineMailWorker`): it only asks for its own work. */
fun interface BackgroundPass {
    suspend fun run()
}

@Module
@InstallIn(SingletonComponent::class)
internal interface BackgroundPassModule {
    @Multibinds
    fun passes(): Set<@JvmSuppressWildcards BackgroundPass>
}
