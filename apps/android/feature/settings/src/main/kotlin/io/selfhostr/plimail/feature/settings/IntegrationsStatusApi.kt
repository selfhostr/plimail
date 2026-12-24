package io.selfhostr.plimail.feature.settings

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.serialization.Serializable
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.http.GET

/**
 * `integrations.status` (specs/api/oauth.md#integrationsstatus): which providers this server sends to their own page.
 * By hand: the rest of its group is the administration's, which the phone does not have. A field left out reads as no.
 */
interface IntegrationsStatusApi {
    @GET("api/integrations/status")
    suspend fun status(): Response<ProviderSignIns>
}

@Serializable
data class ProviderSignIns(val microsoft: MicrosoftSignIns = MicrosoftSignIns(), val google: GoogleSignIns = GoogleSignIns())

@Serializable
data class MicrosoftSignIns(val configured: Boolean = false)

@Serializable
data class GoogleSignIns(val signIn: Boolean = false)

@Module
@InstallIn(SingletonComponent::class)
object IntegrationsStatusApiModule {
    @Provides
    fun integrationsStatusApi(retrofit: Retrofit): IntegrationsStatusApi = retrofit.create(IntegrationsStatusApi::class.java)
}
