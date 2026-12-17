package io.selfhostr.plimail.core.push

import kotlinx.serialization.Serializable
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.POST

/**
 * `push.registerDevice` with the `features` the generated client does not know yet (specs/api/push.md#features): what
 * the install can show beyond new mail. Written by hand like the chat's own client; the answer is read for its id only.
 */
interface PushDeviceApi {
    @POST("api/push/devices")
    suspend fun register(@Body body: RegisterDeviceBody): Response<RegisteredDevice>
}

@Serializable
data class RegisterDeviceBody(
    val platform: String,
    val endpoint: String,
    val keys: RegisterDeviceKeys,
    val appVersion: String,
    val locale: String,
    val previews: Boolean,
    val features: List<String>,
)

@Serializable
data class RegisterDeviceKeys(val p256dh: String, val auth: String)

@Serializable
data class RegisteredDevice(val device: RegisteredDeviceId)

@Serializable
data class RegisteredDeviceId(val id: String)
