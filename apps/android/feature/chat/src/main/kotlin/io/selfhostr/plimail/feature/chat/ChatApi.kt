package io.selfhostr.plimail.feature.chat

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query
import javax.inject.Singleton

/** The v1 routes of the team chat the phone uses (specs/api/chat.md): no team management, no webhooks. */
internal interface ChatApi {
    @GET("api/chat/me")
    suspend fun me(): Response<ChatMe>

    @GET("api/chat/members")
    suspend fun members(): Response<MembersResponse>

    @GET("api/chat/conversations")
    suspend fun conversations(): Response<ConversationsResponse>

    @POST("api/chat/directs")
    suspend fun openDirect(@Body body: OpenDirectBody): Response<ConversationResponse>

    @GET("api/chat/conversations/{id}/messages")
    suspend fun messages(
        @Path("id") id: String,
        @Query("before") before: String? = null,
        @Query("limit") limit: Int? = null,
    ): Response<MessagesPage>

    @POST("api/chat/conversations/{id}/messages")
    suspend fun send(@Path("id") id: String, @Body body: SendBody): Response<MessageResponse>

    @POST("api/chat/conversations/{id}/read")
    suspend fun markRead(@Path("id") id: String, @Body body: ReadBody): Response<OkBody>
}

@Module
@InstallIn(SingletonComponent::class)
internal object ChatModule {
    @Provides
    @Singleton
    fun chatApi(retrofit: Retrofit): ChatApi = retrofit.create(ChatApi::class.java)
}
