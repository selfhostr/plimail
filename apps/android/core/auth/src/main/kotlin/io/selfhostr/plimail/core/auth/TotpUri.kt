package io.selfhostr.plimail.core.auth

import java.net.URLEncoder

/**
 * The `otpauth://` link that opens an authenticator app on the phone itself, in the exact form the server writes
 * into its QR code (`totpUri` in apps/api/src/auth/totp.ts), so both enroll the same entry.
 */
object TotpUri {
    private const val ISSUER = "Plimail"

    fun build(username: String, secret: String): String =
        "otpauth://totp/$ISSUER:${encode(username)}?secret=$secret&period=30&digits=6&algorithm=SHA1&issuer=$ISSUER"

    /** `encodeURIComponent`: a space is %20, never `+`. */
    private fun encode(value: String): String =
        URLEncoder.encode(value, "UTF-8").replace("+", "%20").replace("%7E", "~").replace("*", "%2A")

    /** The secret in groups of four to read it out or type it in: `JBSW Y3DP EHPK 3PXP`. */
    fun grouped(secret: String): String = secret.chunked(4).joinToString(" ")
}
