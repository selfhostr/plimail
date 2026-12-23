package io.selfhostr.plimail.feature.chat

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import retrofit2.Response
import retrofit2.Retrofit
import kotlinx.serialization.json.JsonObject
import okhttp3.RequestBody
import okhttp3.ResponseBody
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query
import retrofit2.http.Streaming
import retrofit2.http.Url
import javax.inject.Singleton

/**
 * The routes of the team chat the phone uses (specs/api/chat.md, chat-presence.md, chat-profile.md): no webhooks and no search yet. Written by hand, the generated client not having them.
 */
internal interface ChatApi {
    @GET("api/chat/me")
    suspend fun me(): Response<ChatMe>

    /** Who wears which decoration (specs/api/chat-decorations.md); `404` when the server has none. */
    @GET("api/chat/decorations/directory")
    suspend fun decorationDirectory(): Response<DecorationDirectory>

    /** Wears a decoration (`{"decoration": id | null}`); `409 decoration_taken` when someone else has it, `404 decorations_unavailable` without the feature. */
    @PUT("api/chat/profile/decoration")
    suspend fun wearDecoration(@Body body: JsonObject): Response<WornDecoration>

    @GET("api/chat/members")
    suspend fun members(): Response<MembersResponse>

    @GET("api/chat/conversations")
    suspend fun conversations(): Response<ConversationsResponse>

    /** The bots of the organisation and its bot channel (v2.5; `404` on an older server). Read only here. */
    @GET("api/chat/bots")
    suspend fun bots(): Response<ChatBotList>

    @POST("api/chat/directs")
    suspend fun openDirect(@Body body: OpenDirectBody): Response<ConversationResponse>

    @GET("api/chat/conversations/{id}/messages")
    suspend fun messages(
        @Path("id") id: String,
        @Query("before") before: String? = null,
        @Query("limit") limit: Int? = null,
        /** v2.1: the page centred on a seq (opens a message in its place) or the one just after it; at most one of the three. */
        @Query("around") around: String? = null,
        @Query("after") after: String? = null,
    ): Response<MessagesPage>

    @POST("api/chat/conversations/{id}/messages")
    suspend fun send(@Path("id") id: String, @Body body: SendBody): Response<MessageResponse>

    /** The same send with a body written by the caller, for one that OkHttp must not repeat by itself (ShareSender). */
    @POST("api/chat/conversations/{id}/messages")
    suspend fun sendRaw(@Path("id") id: String, @Body body: RequestBody): Response<MessageResponse>

    /** v2.6: the caller's own notifications and hidden choice for one conversation. */
    @PATCH("api/chat/conversations/{id}/settings")
    suspend fun setSettings(@Path("id") id: String, @Body body: JsonObject): Response<JsonObject>

    /** The user's preferences, whole: the app reads `chatOrder` from it (the generated client does not know it yet). */
    @GET("api/auth/preferences")
    suspend fun preferences(): Response<JsonObject>

    /** The accounts as plain JSON: do they say `notifications` (the places), a sign that the server has the chat default. */
    @GET("api/accounts")
    suspend fun accountsRaw(): Response<kotlinx.serialization.json.JsonArray>

    @POST("api/chat/conversations/{id}/read")
    suspend fun markRead(@Path("id") id: String, @Body body: ReadBody): Response<OkBody>

    /** Any member of the organisation; the caller becomes the team's creator. */
    @POST("api/chat/teams")
    suspend fun createTeam(@Body body: CreateTeamBody): Response<TeamResponse>

    /** The author only, never a webhook's message (`403 chat_not_author`, `chat_message_webhook`); a deleted one is `409 chat_message_deleted`. */
    @PATCH("api/chat/conversations/{id}/messages/{messageId}")
    suspend fun editMessage(@Path("id") id: String, @Path("messageId") messageId: String, @Body body: kotlinx.serialization.json.JsonObject): Response<MessageResponse>

    /** A posts channel's posts, newest activity first; `before` is the `lastActivityAt` of the last one of the previous page. `400 chat_not_posts` elsewhere. */
    @GET("api/chat/conversations/{id}/posts")
    suspend fun posts(@Path("id") id: String, @Query("before") before: String? = null, @Query("limit") limit: Int? = null): Response<PostsPage>

    /** One post with its replies (up to 500), oldest first. */
    @GET("api/chat/conversations/{id}/posts/{postId}")
    suspend fun post(@Path("id") id: String, @Path("postId") postId: String): Response<PostResponse>

    /** The team's webhooks, each with `mine` (the team's members; a direct message is `404 chat_not_found`). */
    @GET("api/chat/conversations/{id}/webhooks")
    suspend fun webhooks(@Path("id") id: String): Response<WebhooksResponse>

    /** The same rules of who: the message stays, as a deleted one. */
    @DELETE("api/chat/conversations/{id}/messages/{messageId}")
    suspend fun deleteMessage(@Path("id") id: String, @Path("messageId") messageId: String): Response<MessageResponse>

    /** The team's creator or an organisation admin: `403 chat_team_manager_required` otherwise. A team is its conversation: same id. */
    @PATCH("api/chat/teams/{id}")
    suspend fun updateTeam(@Path("id") id: String, @Body body: UpdateTeamBody): Response<TeamResponse>

    @DELETE("api/chat/teams/{id}")
    suspend fun deleteTeam(@Path("id") id: String): Response<OkBody>

    /** The members of one conversation, with their photo and status (v2.1). */
    @GET("api/chat/conversations/{id}/members")
    suspend fun conversationMembers(@Path("id") id: String): Response<MembersResponse>

    /** The raw file, its type in `Content-Type`, its name in [filename] (`encodeURIComponent`). */
    @POST("api/chat/conversations/{id}/attachments")
    suspend fun uploadAttachment(
        @Path("id") id: String,
        @Header("X-Filename") filename: String,
        @Body file: RequestBody,
        /** A voice note (chat-voice.md#upload): both headers, or neither; a null header is not sent. */
        @Header("X-Voice-Duration-Ms") voiceDurationMs: Long? = null,
        @Header("X-Voice-Waveform") voiceWaveform: String? = null,
    ): Response<AttachmentResponse>

    /** The author takes a link card off their message: the message as everyone now sees it (`403 chat_not_author`). */
    @DELETE("api/chat/conversations/{id}/messages/{messageId}/previews/{previewId}")
    suspend fun removePreview(
        @Path("id") id: String,
        @Path("messageId") messageId: String,
        @Path("previewId") previewId: String,
    ): Response<MessageResponse>

    /** Any member; the summary is made once and cached for everyone. */
    @POST("api/chat/conversations/{id}/attachments/{attachmentId}/summary")
    suspend fun summarizeVoice(@Path("id") id: String, @Path("attachmentId") attachmentId: String): Response<VoiceSummaryResponse>

    @DELETE("api/chat/conversations/{id}/attachments/{attachmentId}")
    suspend fun deleteAttachment(@Path("id") id: String, @Path("attachmentId") attachmentId: String): Response<OkBody>

    /** Bytes of a path the server gave (an attachment's `url`, a GIF's `src`, a photo's `photoUrl`). */
    @Streaming
    @GET
    suspend fun download(@Url path: String): Response<ResponseBody>

    @PUT("api/chat/conversations/{id}/messages/{messageId}/reactions/{emoji}")
    suspend fun addReaction(
        @Path("id") id: String,
        @Path("messageId") messageId: String,
        @Path("emoji") emoji: String,
    ): Response<ReactionsResponse>

    @DELETE("api/chat/conversations/{id}/messages/{messageId}/reactions/{emoji}")
    suspend fun removeReaction(
        @Path("id") id: String,
        @Path("messageId") messageId: String,
        @Path("emoji") emoji: String,
    ): Response<ReactionsResponse>

    /** Needs `features.gifs`: `404 chat_gifs_disabled` otherwise. An empty [q] is the trending GIFs. */
    @GET("api/chat/gifs")
    suspend fun gifs(
        @Query("q") q: String? = null,
        @Query("offset") offset: Int? = null,
        @Query("limit") limit: Int? = null,
    ): Response<GifsPage>

    @GET("api/chat/presence/settings")
    suspend fun presenceSettings(): Response<ChatPresenceSettings>

    /** [body] holds `status` (a string, or null for automatic) and/or `calendarDnd`; a key left out is not changed. */
    @PATCH("api/chat/presence/settings")
    suspend fun updatePresenceSettings(@Body body: JsonObject): Response<ChatPresenceSettings>

    @GET("api/chat/profiles")
    suspend fun profiles(): Response<ProfilesResponse>

    /** The photo itself, `Content-Type: image/jpeg` or `image/png`, at most 5 MB. */
    @PUT("api/chat/profile/photo")
    suspend fun uploadPhoto(@Body photo: RequestBody): Response<ProfileResponse>

    @DELETE("api/chat/profile/photo")
    suspend fun deletePhoto(): Response<OkBody>
}

@Module
@InstallIn(SingletonComponent::class)
internal object ChatModule {
    @Provides
    @Singleton
    fun chatApi(retrofit: Retrofit): ChatApi = retrofit.create(ChatApi::class.java)
}
