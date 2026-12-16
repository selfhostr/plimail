package io.selfhostr.plimail.feature.settings

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.serialization.Serializable
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.Path

/**
 * The key routes of `packages/contract/src/api/pgp.ts` on the branch `noe/maildev`, written by hand: the
 * OpenAPI file of main only has empty routes for them. It follows that file until the OpenAPI of main carries
 * the routes; then this goes and the generated `PgpApi` takes its place. The armored keys are not read here
 * (the phone never decrypts), so the models leave them out.
 */
interface PgpApi {
    @GET("api/pgp/keys")
    suspend fun listKeys(): Response<PgpOwnKeys>

    @PATCH("api/pgp/keys/{id}")
    suspend fun patchKey(@Path("id") id: String, @Body body: PgpPatchKeyBody): Response<PgpOk>

    @DELETE("api/pgp/keys/{id}")
    suspend fun removeKey(@Path("id") id: String): Response<PgpOk>

    @GET("api/pgp/keyring")
    suspend fun listKeyring(): Response<PgpKeyringList>

    @POST("api/pgp/keyring")
    suspend fun addToKeyring(@Body body: PgpAddToKeyringBody): Response<PgpKeyringAdded>

    @PATCH("api/pgp/keyring/{fingerprint}")
    suspend fun setVerified(@Path("fingerprint") fingerprint: String, @Body body: PgpSetVerifiedBody): Response<PgpOk>

    @DELETE("api/pgp/keyring/{fingerprint}")
    suspend fun removeFromKeyring(@Path("fingerprint") fingerprint: String): Response<PgpOk>
}

@Serializable
data class PgpOk(val ok: Boolean = true)

@Serializable
data class PgpOwnKey(
    val id: String,
    val accountId: String? = null,
    val fingerprint: String,
    val emails: List<String> = emptyList(),
    val auto: Boolean = false,
    val stale: Boolean = false,
    /** `passphrase` or `login`: what opens the private key. */
    val protection: String = "passphrase",
)

@Serializable
data class PgpOwnKeys(val keys: List<PgpOwnKey> = emptyList())

@Serializable
data class PgpKeyringEntry(
    val id: String,
    val email: String,
    val fingerprint: String,
    /** `manual`, `wkd`, `autocrypt` or `attachment`. */
    val source: String = "manual",
    val verified: Boolean = false,
)

@Serializable
data class PgpKeyringList(val keys: List<PgpKeyringEntry> = emptyList())

/** `accountId` null clears the link: the body is sent with [io.selfhostr.plimail.core.network.PlimailHttp.requestJson], which writes the null. */
@Serializable
data class PgpPatchKeyBody(val accountId: String?)

/** `pgp.addToKeyring`: a correspondent's public key, pasted. */
@Serializable
data class PgpAddToKeyringBody(val armored: String, val source: String)

@Serializable
data class PgpKeyringAdded(val added: List<PgpKeyringEntry> = emptyList())

@Serializable
data class PgpSetVerifiedBody(val verified: Boolean)

@Module
@InstallIn(SingletonComponent::class)
object PgpApiModule {
    @Provides
    fun pgpApi(retrofit: Retrofit): PgpApi = retrofit.create(PgpApi::class.java)
}
