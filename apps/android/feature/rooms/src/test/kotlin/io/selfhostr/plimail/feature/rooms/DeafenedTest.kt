package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.core.network.PlimailHttp
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Crossed-out headphones: what is read, which badge a person gets, and how the list carries it. */
class DeafenedTest {
    @Test
    fun `a participant without the field is not deafened, one with it is`() {
        val json = PlimailHttp.json
        val none = json.decodeFromString<ChatRoomParticipant>("""{"identity":"u1","name":"Ada","muted":false}""")
        assertFalse(none.deafened)
        val deaf = json.decodeFromString<ChatRoomParticipant>("""{"identity":"u2","name":"Bob","muted":true,"deafened":true}""")
        assertTrue(deaf.deafened)
    }

    @Test
    fun `the headphones replace the microphone, never both`() {
        assertEquals(SoundBadge.None, person("a").soundBadge())
        assertEquals(SoundBadge.Muted, person("a", muted = true).soundBadge())
        assertEquals(SoundBadge.Deafened, person("a", muted = true).copy(deafened = true).soundBadge())
        // A deafened person the server did not also call muted still shows the headphones.
        assertEquals(SoundBadge.Deafened, person("a").copy(deafened = true).soundBadge())
        assertEquals(SoundBadge.Deafened, ChatRoomParticipant("u", muted = true, deafened = true).soundBadge())
        assertEquals(SoundBadge.Muted, ChatRoomParticipant("u", muted = true).soundBadge())
        assertEquals(SoundBadge.None, ChatRoomParticipant("u").soundBadge())
    }

    @Test
    fun `the list takes the server's word for the others and the own choice for the local person`() {
        val people = listOf(person("me", local = true), person("u2"), person("u3"))
        val out = withDeafened(people, remote = setOf("u2", "me"), own = false)
        assertEquals(listOf(false, true, false), out.map { it.deafened })
        assertEquals(listOf(true, false, false), withDeafened(people, remote = emptySet(), own = true).map { it.deafened })
    }

    @Test
    fun `nothing changed, the same list comes back`() {
        val people = listOf(person("me", local = true).copy(deafened = true), person("u2").copy(deafened = true), person("u3"))
        assertSame(people, withDeafened(people, remote = setOf("u2"), own = true))
    }
}
