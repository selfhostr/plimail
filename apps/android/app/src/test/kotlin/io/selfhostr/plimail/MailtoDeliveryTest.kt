package io.selfhostr.plimail

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MailtoDeliveryTest {
    @Test
    fun `opens when signed in, unlocked and no draft is open`() = assertTrue(canDeliverMailto(signedIn = true, locked = false, composerOpen = false))

    @Test
    fun `waits for the sign-in`() = assertFalse(canDeliverMailto(signedIn = false, locked = false, composerOpen = false))

    @Test
    fun `waits for the unlock`() = assertFalse(canDeliverMailto(signedIn = true, locked = true, composerOpen = false))

    @Test
    fun `never replaces a draft that is open`() = assertFalse(canDeliverMailto(signedIn = true, locked = false, composerOpen = true))
}
