package io.selfhostr.plimail.feature.lock

import io.selfhostr.plimail.core.auth.BiometricRequest
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import javax.crypto.Cipher

class PromptTurnTest {
    private val turn = PromptTurn()
    private val strong = BiometricRequest.Strong(Cipher.getInstance("AES/GCM/NoPadding"))

    @Test
    fun `leaving with the prompt open asks again on the return, told of its end or not`() {
        turn.opened(strong)
        assertTrue(turn.stopped(changingConfigurations = false))
        assertFalse(turn.open)
        turn.opened(BiometricRequest.Weak)
        assertFalse(turn.stopped(changingConfigurations = false))
        assertTrue(turn.ended(visible = false))
        assertFalse(turn.open)
    }

    @Test
    fun `cancelled in sight, over the phone's own lock, or turned round, it does not come back by itself`() {
        turn.opened(strong)
        assertFalse(turn.ended(visible = true))
        turn.opened(BiometricRequest.Weak)
        assertFalse(turn.stopped(changingConfigurations = false))
        assertTrue(turn.open)
        assertFalse(turn.ended(visible = true))
        turn.opened(strong)
        assertFalse(turn.stopped(changingConfigurations = true))
    }
}
