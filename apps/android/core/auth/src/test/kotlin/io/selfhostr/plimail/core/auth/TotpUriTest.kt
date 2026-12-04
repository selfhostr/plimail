package io.selfhostr.plimail.core.auth

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** The link must be the one the server puts in its QR code (apps/api/src/auth/totp.ts `totpUri`). */
class TotpUriTest {
    @Test
    fun `same form as the server QR code`() {
        assertEquals(
            "otpauth://totp/Plimail:alice?secret=JBSWY3DPEHPK3PXP&period=30&digits=6&algorithm=SHA1&issuer=Plimail",
            TotpUri.build("alice", "JBSWY3DPEHPK3PXP"),
        )
    }

    @Test
    fun `the user name is percent encoded like encodeURIComponent`() {
        assertEquals("otpauth://totp/Plimail:a%20b%40x.ch?", TotpUri.build("a b@x.ch", "S").substringBefore("secret="))
    }

    @Test
    fun `the secret is read in groups of four`() {
        assertEquals("JBSW Y3DP EHPK 3PXP", TotpUri.grouped("JBSWY3DPEHPK3PXP"))
        assertEquals("ABCD EF", TotpUri.grouped("ABCDEF"))
    }
}
