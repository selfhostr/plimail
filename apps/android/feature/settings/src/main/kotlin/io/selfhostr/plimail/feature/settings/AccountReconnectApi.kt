package io.selfhostr.plimail.feature.settings

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.models.ReconnectReport
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.http.POST
import retrofit2.http.Path

/**
 * `accounts.reconnect` with `wait=1` (specs/api/accounts.md#accountsreconnect), which says how the connection went.
 * By hand: the generated `accountsReconnect` answers a union tried in order, and `{ ok: true, connection: "failed" }`
 * already reads as its first branch, `{ ok }`, so the report never comes out of it.
 */
interface AccountReconnectApi {
    @POST("api/accounts/{id}/reconnect?wait=1")
    suspend fun reconnect(@Path("id") id: String): Response<ReconnectReport>
}

@Module
@InstallIn(SingletonComponent::class)
object AccountReconnectApiModule {
    @Provides
    fun accountReconnectApi(retrofit: Retrofit): AccountReconnectApi = retrofit.create(AccountReconnectApi::class.java)
}
