package io.selfhostr.plimail.core.auth

import kotlinx.serialization.Serializable

/** What the app keeps after a device sign-in: where, who, and the device token (shown once by the server). */
@Serializable
data class StoredSession(
    val serverUrl: String,
    val token: String,
    val deviceId: String,
    val username: String,
)
