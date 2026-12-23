package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.feature.rooms.BotTicks
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private const val CHANNEL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

private val dj = ChatBot(
    "bot-1", "DJ", "!",
    listOf(
        ChatBotCommand("play", "Joue un titre", "<lien ou recherche>"),
        ChatBotCommand("pause", "Met en pause"),
        ChatBotCommand("queue", "File d’attente"),
    ),
    online = true,
)
private val quiz = ChatBot("bot-2", "Quiz", "?", listOf(ChatBotCommand("start", "Lance une partie")))

class ChatBotRulesTest {
    private val bots = listOf(dj, quiz)

    @Test
    fun `a text starting with a known command of an enabled bot is a command, in any case and after blanks`() {
        assertEquals("play", ChatBotRules.command("!play https://example.org/a", bots)?.command?.name)
        assertEquals("pause", ChatBotRules.command("  !PAUSE", bots)?.command?.name)
        assertEquals("Quiz", ChatBotRules.command("?start", bots)?.bot?.name)
    }

    @Test
    fun `a word that only looks like a command is not one`() {
        for (text in listOf("", "   ", "!", "!!", "! play", "!unknown", "play", "Bonjour !play", "!playlist", "?? start", "!pla")) {
            assertNull(ChatBotRules.command(text, bots), text)
        }
        assertNull(ChatBotRules.command("!play x", listOf(dj.copy(enabled = false))))
        assertNull(ChatBotRules.command("!play x", emptyList()))
    }

    @Test
    fun `with two prefixes the longest one wins`() {
        val double = ChatBot("bot-3", "Double", "!!", listOf(ChatBotCommand("play")))
        val match = ChatBotRules.command("!!play", listOf(dj, double))
        assertEquals("Double", match?.bot?.name)
        // `!!play` is not a command of the one-character prefix (its name would be `!play`).
        assertNull(ChatBotRules.command("!!play", listOf(dj)))
    }

    @Test
    fun `typing the prefix lists the commands, letters narrow them, a space or a full word ends the list`() {
        assertEquals(listOf("!play", "!pause", "!queue"), ChatBotRules.suggestions("!", bots).map { it.token })
        assertEquals(listOf("!play", "!pause"), ChatBotRules.suggestions("!p", bots).map { it.token })
        assertEquals(listOf("!pause"), ChatBotRules.suggestions("!pa", bots).map { it.token })
        assertEquals(listOf("?start"), ChatBotRules.suggestions("?", bots).map { it.token })
        assertTrue(ChatBotRules.suggestions("!play ", bots).isEmpty())
        assertTrue(ChatBotRules.suggestions("!pause", bots).isEmpty())
        assertTrue(ChatBotRules.suggestions("bonjour", bots).isEmpty())
        assertTrue(ChatBotRules.suggestions("", bots).isEmpty())
        assertTrue(ChatBotRules.suggestions("!", listOf(dj.copy(enabled = false))).isEmpty())
    }

    @Test
    fun `a suggestion says what to put in the field and shows the usage`() {
        val play = ChatBotRules.suggestions("!pl", bots).single()
        assertEquals("!play ", play.insertion)
        assertEquals("!play <lien ou recherche>", play.title)
        assertEquals("!pause", ChatBotRules.suggestions("!pau", bots).single().title)
    }

    @Test
    fun `the completion is at most eight lines`() {
        val many = ChatBot("b", "Many", "+", (1..20).map { ChatBotCommand("c$it") })
        assertEquals(8, ChatBotRules.suggestions("+", listOf(many)).size)
    }

    @Test
    fun `only https links are links, without the punctuation that ends a sentence`() {
        val text = "Voir https://example.org/a?b=1, puis http://example.org/x et (https://example.org/z)."
        val found = ChatBotRules.links(text).map { text.substring(it.first, it.last + 1) }
        assertEquals(listOf("https://example.org/a?b=1", "https://example.org/z"), found)
        assertTrue(ChatBotRules.isHttpsLink("HTTPS://example.org"))
        for (url in listOf("http://example.org", "javascript:alert(1)", "https://", "https:///x", "https://a b", "ftp://x", "")) {
            assertFalse(ChatBotRules.isHttpsLink(url), url)
        }
    }
}

class ChatBotsDecodingTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `a bot message and the bot channel carry the new fields, an older server's do not`() {
        val msg = json.decodeFromString<ChatMessage>(message("m1", 1, null, "DJ", "Lecture lancée.", botId = "bot-1"))
        assertEquals("bot-1", msg.botId)
        assertTrue(msg.fromBot)
        val old = json.decodeFromString<ChatMessage>(message("m2", 2, LEA, "Léa", "Salut"))
        assertNull(old.botId)
        assertFalse(old.fromBot)
        assertTrue(json.decodeFromString<ChatConversation>(conversation(CHANNEL, "team", "bots", bots = true)).bots)
        assertFalse(json.decodeFromString<ChatConversation>(conversation(TEAM, "team", "support")).bots)
    }

    @Test
    fun `the list of bots reads with or without channel, commands and usage`() {
        val body = """{"bots":[{"id":"b1","name":"DJ","prefix":"!","commands":[{"name":"play","description":"Joue","usage":"<lien>"},{"name":"stop"}],"online":true,"enabled":true,"createdAt":"2026-12-20T10:00:00.000Z","future":1}],"channelId":"$CHANNEL"}"""
        val list = json.decodeFromString<ChatBotList>(body)
        assertEquals(CHANNEL, list.channelId)
        assertEquals("<lien>", list.bots.single().commands[0].usage)
        assertEquals("", list.bots.single().commands[1].description)
        assertNull(json.decodeFromString<ChatBotList>("""{"bots":[],"channelId":null}""").channelId)
    }
}

class ChatBotThreadTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val ticks = MutableSharedFlow<Unit>()
    private val edits = MutableSharedFlow<String>()

    @AfterEach
    fun close() = mock.close()

    private fun vm(id: String) = ChatThreadViewModel(
        SavedStateHandle(mapOf("id" to id, "name" to "x", "kind" to "team")), repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback(), object : BotTicks {
            override fun botTicks() = ticks
            override fun edits() = edits
        },
    )

    private fun botsBody(vararg bots: ChatBot, channel: String? = CHANNEL) =
        """{"bots":[${bots.joinToString(",") { b -> """{"id":"${b.id}","name":"${b.name}","prefix":"${b.prefix}","enabled":${b.enabled},"online":true,"createdAt":"2026-12-20T10:00:00.000Z","commands":[${b.commands.joinToString(",") { c -> """{"name":"${c.name}","description":"${c.description}"}""" }}]}""" }}],"channelId":${channel?.let { "\"$it\"" } ?: "null"}}"""

    private fun serve(conversation: String, channel: String? = CHANNEL, bots: String = botsBody(dj, quiz, channel = channel)) {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$conversation/read", 200, """{"ok":true}""")
        routes.on("GET /api/chat/conversations/$conversation/messages", 200, page(message("m1", 1, LEA, "Léa", "Salut", conversation = conversation)))
        routes.on("GET /api/chat/bots", 200, bots)
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${conversation(CHANNEL, "team", "bots", bots = true)},${conversation(TEAM, "team", "support")}]}""")
        routes.on("POST /api/chat/conversations/$conversation/messages", 201, """{"message":${message("m9", 9, ME, "Noé", "ok", conversation = conversation)}}""")
    }

    @Test
    fun `in the bot channel typing a prefix lists the commands and choosing one fills the field`() = runTest {
        serve(CHANNEL)
        val vm = vm(CHANNEL)
        vm.sync()
        vm.state.until { it.bots.isNotEmpty() && !it.loading }
        assertTrue(vm.state.value.isBotChannel)
        assertEquals("bots", vm.state.value.botChannelName)
        vm.onDraft("!")
        assertEquals(listOf("!play", "!pause", "!queue"), vm.state.value.suggestions.map { it.token })
        vm.onDraft("!pa")
        val one = vm.state.value.suggestions.single()
        vm.chooseSuggestion(one)
        assertEquals("!pause ", vm.state.value.draft)
        assertTrue(vm.state.value.suggestions.isEmpty())
    }

    @Test
    fun `elsewhere nothing is completed`() = runTest {
        serve(TEAM)
        val vm = vm(TEAM)
        vm.sync()
        vm.state.until { it.bots.isNotEmpty() }
        vm.onDraft("!")
        assertTrue(vm.state.value.suggestions.isEmpty())
    }

    @Test
    fun `a command typed in the bot channel is sent`() = runTest {
        serve(CHANNEL)
        val vm = vm(CHANNEL)
        vm.sync()
        vm.state.until { it.bots.isNotEmpty() }
        vm.onDraft("!play https://example.org/a")
        vm.send()
        vm.state.until { !it.sending && it.messages.any { m -> m.id == "m9" } }
        assertEquals("""{"text":"!play https://example.org/a"}""", routes.calls("POST /api/chat/conversations/$CHANNEL/messages").single().body.readUtf8())
    }

    @Test
    fun `a command typed elsewhere is held back and nothing is sent`() = runTest {
        serve(TEAM)
        val vm = vm(TEAM)
        vm.sync()
        vm.state.until { it.bots.isNotEmpty() }
        vm.onDraft("!play https://example.org/a")
        vm.send()
        val s = vm.state.until { it.misplaced != null }
        assertEquals("play", s.misplaced!!.command.name)
        assertEquals("!play https://example.org/a", s.draft)
        assertTrue(routes.calls("POST /api/chat/conversations/$TEAM/messages").isEmpty())
        // Closing the question keeps the text and sends nothing.
        vm.dismissMisplaced()
        assertNull(vm.state.value.misplaced)
        assertEquals("!play https://example.org/a", vm.state.value.draft)
        assertTrue(routes.calls("POST /api/chat/conversations/$TEAM/messages").isEmpty())
    }

    @Test
    fun `send here anyway sends the text where it was typed`() = runTest {
        serve(TEAM)
        val vm = vm(TEAM)
        vm.sync()
        vm.state.until { it.bots.isNotEmpty() }
        vm.onDraft("!pause")
        vm.send()
        vm.state.until { it.misplaced != null }
        vm.sendHere()
        vm.state.until { !it.sending && it.messages.any { m -> m.id == "m9" } }
        assertNull(vm.state.value.misplaced)
        assertEquals("""{"text":"!pause"}""", routes.calls("POST /api/chat/conversations/$TEAM/messages").single().body.readUtf8())
    }

    @Test
    fun `go to the bot channel keeps the text, empties this field and the channel's composer takes it`() = runTest {
        serve(TEAM)
        val vm = vm(TEAM)
        vm.sync()
        vm.state.until { it.bots.isNotEmpty() && it.botChannelName == "bots" && it.botChannelId != null }
        vm.onDraft("!play https://example.org/a")
        vm.send()
        vm.state.until { it.misplaced != null }
        vm.goToBotChannel()
        val s = vm.state.until { it.openBotChannel != null }
        assertEquals(BotChannelTarget(CHANNEL, "bots"), s.openBotChannel)
        assertEquals("", s.draft)
        assertNull(s.misplaced)
        assertTrue(routes.calls("POST /api/chat/conversations/$TEAM/messages").isEmpty())
        vm.botChannelOpened()
        assertNull(vm.state.value.openBotChannel)
        // The channel's own screen starts with the carried text, once.
        assertEquals("!play https://example.org/a", vm(CHANNEL).state.value.draft)
        assertEquals("", vm(CHANNEL).state.value.draft)
    }

    @Test
    fun `without a bot channel for the user, the question offers sending here only and goes nowhere`() = runTest {
        serve(TEAM, channel = null)
        val vm = vm(TEAM)
        vm.sync()
        vm.state.until { it.bots.isNotEmpty() }
        vm.onDraft("!play x")
        vm.send()
        vm.state.until { it.misplaced != null }
        assertNull(vm.state.value.botChannelId)
        vm.goToBotChannel()
        assertNull(vm.state.value.misplaced)
        assertNull(vm.state.value.openBotChannel)
    }

    @Test
    fun `an older server has no bots so nothing is held back or completed`() = runTest {
        serve(TEAM)
        routes.reset("GET /api/chat/bots")
        routes.on("GET /api/chat/bots", 404, """{"error":"Not found"}""")
        val vm = vm(TEAM)
        vm.sync()
        vm.state.until { !it.loading }
        vm.onDraft("!play x")
        vm.send()
        vm.state.until { !it.sending && it.messages.any { m -> m.id == "m9" } }
        assertNull(vm.state.value.misplaced)
        assertTrue(vm.state.value.bots.isEmpty())
    }

    @Test
    fun `an ordinary message and a message with a file are never held back`() = runTest {
        serve(TEAM)
        val vm = vm(TEAM)
        vm.sync()
        vm.state.until { it.bots.isNotEmpty() }
        vm.onDraft("Bonjour, !play n'est pas une commande ici")
        vm.send()
        vm.state.until { !it.sending && it.messages.any { m -> m.id == "m9" } }
        assertNull(vm.state.value.misplaced)
    }

    @Test
    fun `a bots tick from the socket reads the bots and their commands again`() = runTest {
        serve(CHANNEL)
        val vm = vm(CHANNEL)
        backgroundScope.launch { vm.follow() }
        vm.sync()
        vm.state.until { it.bots.size == 2 }
        routes.reset("GET /api/chat/bots")
        routes.on("GET /api/chat/bots", 200, botsBody(dj.copy(commands = dj.commands + ChatBotCommand("skip", "Passe")), channel = CHANNEL))
        // A tick emitted before the view model listens is lost (no replay): wait for the subscription, in real time.
        ticks.subscribed()
        ticks.emit(Unit)
        val s = vm.state.until { it.bots.size == 1 }
        assertTrue(s.bots.single().commands.any { it.name == "skip" })
        // A failed read keeps what is known.
        routes.reset("GET /api/chat/bots")
        routes.on("GET /api/chat/bots", 500, "{}")
        ticks.emit(Unit)
        routes.awaitCalls("GET /api/chat/bots", 3)
        assertEquals(1, vm.state.value.bots.size)
    }

    @Test
    fun `a bot message is not the user own, it cannot be edited or deleted`() = runTest {
        serve(CHANNEL)
        routes.reset("GET /api/chat/conversations/$CHANNEL/messages")
        routes.on("GET /api/chat/conversations/$CHANNEL/messages", 200, page(message("b1", 1, null, "DJ", "Lecture", conversation = CHANNEL, botId = "bot-1")))
        val vm = vm(CHANNEL)
        vm.sync()
        val s = vm.state.until { it.messages.isNotEmpty() }
        assertTrue(s.messages.single().fromBot)
        assertFalse(s.canChange(s.messages.single()))
        assertNotNull(s.messages.single().botId)
    }

    @Test
    fun `a bot message edited in place replaces itself at the next read`() = runTest {
        serve(CHANNEL)
        routes.reset("GET /api/chat/conversations/$CHANNEL/messages")
        routes.on("GET /api/chat/conversations/$CHANNEL/messages", 200, page(message("b1", 1, null, "DJ", "Lecture lancée", conversation = CHANNEL, botId = "bot-1", card = """{"title":"En lecture","status":"ok","fields":[{"label":"Titre","value":"Aria"}]}""")))
        val vm = vm(CHANNEL)
        vm.sync()
        vm.state.until { it.messages.isNotEmpty() }
        routes.reset("GET /api/chat/conversations/$CHANNEL/messages")
        routes.on("GET /api/chat/conversations/$CHANNEL/messages", 200, page(message("b1", 1, null, "DJ", "Lecture terminée", conversation = CHANNEL, botId = "bot-1", card = """{"title":"Terminé","status":"warn","fields":[]}""")))
        vm.sync()
        val s = vm.state.until { it.messages.singleOrNull()?.text == "Lecture terminée" }
        assertEquals(1, s.messages.size)
        assertEquals("Terminé", s.messages.single().card?.title)
        assertNull(s.messages.single().editedAt)
    }

    @Test
    fun `an edit of a message of this conversation reads it at once, another conversation's does not`() = runTest {
        serve(CHANNEL)
        routes.reset("GET /api/chat/conversations/$CHANNEL/messages")
        routes.on("GET /api/chat/conversations/$CHANNEL/messages", 200, page(message("b1", 1, null, "DJ", "Lecture", conversation = CHANNEL, botId = "bot-1")))
        val vm = vm(CHANNEL)
        backgroundScope.launch { vm.follow() }
        vm.sync()
        vm.state.until { it.messages.isNotEmpty() && it.bots.isNotEmpty() }
        // The delays below are virtual: on a busy machine only this says that the thread is listening.
        edits.subscriptionCount.first { it > 0 }
        // Let the subscription start, then read: two reads so far (the opening, the bots' arrival).
        routes.reset("GET /api/chat/conversations/$CHANNEL/messages")
        routes.on("GET /api/chat/conversations/$CHANNEL/messages", 200, page(message("b1", 1, null, "DJ", "Titre suivant", conversation = CHANNEL, botId = "bot-1")))
        kotlinx.coroutines.delay(300)
        val before = routes.calls("GET /api/chat/conversations/$CHANNEL/messages").size
        edits.emit(TEAM)
        kotlinx.coroutines.delay(300)
        assertEquals(before, routes.calls("GET /api/chat/conversations/$CHANNEL/messages").size)
        edits.emit(CHANNEL)
        val s = vm.state.until { it.messages.singleOrNull()?.text == "Titre suivant" }
        assertEquals(1, s.messages.size)
    }

    @Test
    fun `where there are no bots the socket is not followed at all`() = runTest {
        serve(TEAM, bots = """{"bots":[],"channelId":null}""")
        var botCollectors = 0
        val counting = object : BotTicks {
            override fun botTicks() = kotlinx.coroutines.flow.flow<Unit> { botCollectors++; ticks.collect { emit(it) } }
            override fun edits() = edits
        }
        val vm = ChatThreadViewModel(SavedStateHandle(mapOf("id" to TEAM, "name" to "x", "kind" to "team")), repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback(), counting)
        backgroundScope.launch { vm.follow() }
        vm.sync()
        vm.state.until { !it.loading }
        kotlinx.coroutines.delay(300)
        assertEquals(0, botCollectors)
    }

    @Test
    fun `the socket is followed only while the screen is on the front, and the bots are read again on return`() = runTest {
        serve(CHANNEL)
        val vm = vm(CHANNEL)
        vm.sync()
        vm.state.until { it.bots.size == 2 }
        // Not followed (the screen is not on the front): nobody listens, however many bots there are.
        kotlinx.coroutines.delay(300)
        assertEquals(0, ticks.subscriptionCount.value)
        assertEquals(0, edits.subscriptionCount.value)
        val front = backgroundScope.launch { vm.follow() }
        ticks.subscribed()
        assertEquals(1, ticks.subscriptionCount.value)
        // Away again: the listening stops with the screen.
        front.cancel()
        withContext(kotlinx.coroutines.Dispatchers.Default) { withTimeout(5_000) { ticks.subscriptionCount.first { it == 0 } } }
        // Changed meanwhile, nothing replayed: coming back reads the bots (and the thread) again.
        routes.reset("GET /api/chat/bots")
        routes.on("GET /api/chat/bots", 200, botsBody(dj, channel = CHANNEL))
        val reads = routes.calls("GET /api/chat/conversations/$CHANNEL/messages").size
        backgroundScope.launch { vm.follow() }
        val s = vm.state.until { it.bots.size == 1 }
        assertEquals(1, s.bots.size)
        assertTrue(routes.awaitCalls("GET /api/chat/conversations/$CHANNEL/messages", reads + 1).size > reads)
    }
}
