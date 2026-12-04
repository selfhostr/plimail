package io.selfhostr.plimail.core.auth

import kotlinx.serialization.Serializable

/**
 * What the app keeps after a device sign-in: where, who, and the device token (shown once by the server).
 * [refreshedAt] (epoch ms) is when the token was issued, by the sign-in or the last `auth.deviceRefresh`;
 * [expiresAt] is the server's end of the token (ISO 8601), never shown, only read to refresh early. Both are
 * null in a session stored before they existed: the next start refreshes.
 */
@Serializable
data class StoredSession(
    val serverUrl: String,
    val token: String,
    val deviceId: String,
    val username: String,
    val refreshedAt: Long? = null,
    val expiresAt: String? = null,
) {
    /** Never the token: a session printed in a log, a crash or an exception message must not carry it. */
    override fun toString(): String =
        "StoredSession(serverUrl=$serverUrl, token=<redacted>, deviceId=$deviceId, username=$username, " +
            "refreshedAt=$refreshedAt, expiresAt=$expiresAt)"
}
