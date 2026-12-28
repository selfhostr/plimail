package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.a11yProblems
import io.selfhostr.plimail.core.testing.assertAccessible
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant

/** The voice notes on screen: the player, the transcription folded and summarised, the composer's microphone and recorder. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class VoiceScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val json = PlimailHttp.json
    private val playback = MutableStateFlow(PlaybackState())

    private fun ui(content: @Composable () -> Unit) = compose.setContent {
        PlimailTheme {
            CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia, LocalVoicePlayback provides playback) { content() }
        }
    }

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent {
            PlimailTheme(dark = dark) {
                CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia, LocalVoicePlayback provides playback) { content() }
            }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/voice_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/voice_${name}_dark.png")
    }

    private val long = "Bonjour à toutes et à tous, je voulais faire un point rapide sur la recette de demain. " +
        "Le serveur de test est revenu, mais il faut encore vérifier les sauvegardes de la nuit et la migration des boîtes. " +
        "Si quelqu’un peut relire le plan de bascule avant dix heures, ce serait parfait, merci beaucoup à tous."

    private fun note(id: String, status: String = "done", text: String? = "Bonjour, je passe demain matin.", words: Int = 6, summary: String? = null, ms: Long = 12_000) =
        json.decodeFromString<ChatAttachment>(
            voiceAttachment(id, status, text, words, summary, ms, waveform = "[8,20,45,70,90,60,35,50,80,100,70,40,25,45,65,30,15,10]"),
        )

    private fun msg(id: Long, who: ChatMember?, minutesAgo: Long, vararg attachments: ChatAttachment) = ChatMessage(
        id = "m$id", seq = id.toString(), conversationId = "t1", authorId = who?.id ?: ME, authorName = who?.label ?: "Noé",
        text = "", createdAt = Instant.now().minusSeconds(minutesAgo * 60).toString(), attachments = attachments.toList(),
    )

    private val lea = ChatMember(LEA, "lea", "Léa Martin", online = true)
    private val omar = ChatMember(OMAR, "omar", "Omar Benali")

    private fun thread(vararg messages: ChatMessage, extra: ChatThreadUiState.() -> ChatThreadUiState = { this }) =
        ChatThreadUiState(title = "général", myId = ME, loading = false, messages = messages.toList()).extra()

    private val voices = thread(
        msg(1, omar, 30, note("v1", text = long, words = 62)),
        msg(2, lea, 20, note("v2", status = "pending", text = null, words = 0, ms = 4_000)),
        msg(3, null, 10, note("v3", text = "Je regarde ça tout de suite.", words = 6, ms = 3_000)),
        msg(4, lea, 5, note("v4", text = long, words = 62, summary = "Point sur la recette de demain : relire le plan de bascule avant 10 h.")),
        msg(5, omar, 2, note("v5", status = "unavailable", text = null, words = 0, ms = 45_000)),
    )

    // The bubbles merge their children (a long press reacts): the notes are looked up in the unmerged tree.
    private fun n(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true)
    private fun t(text: String) = compose.onNodeWithText(text, useUnmergedTree = true)
    private fun d(description: String) = compose.onNodeWithContentDescription(description, useUnmergedTree = true)
    private fun textOf(tag: String) = n(tag).fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.Text].single().text

    private val omarShort = msg(1, omar, 10, note("v1"))
    private val mineShort = msg(3, null, 5, note("v3", text = "Je regarde ça tout de suite.", words = 6, ms = 3_000))

    private class Calls : ChatThreadActions {
        val log = mutableListOf<String>()
        override fun toggleVoice(attachment: ChatAttachment) { log += "toggle ${attachment.id}" }
        override fun seekVoice(attachment: ChatAttachment, fraction: Float) { log += "seek ${attachment.id} $fraction" }
        override fun cycleVoiceSpeed() { log += "speed" }
        override fun summarize(messageId: String, attachmentId: String) { log += "summarize $messageId $attachmentId" }
        override fun startRecording() { log += "start" }
        override fun stopRecording() { log += "stop" }
        override fun cancelRecording() { log += "cancel" }
        override fun sendVoice() { log += "send" }
        override fun toggleDraftVoice() { log += "draft" }
        override fun dismissRecorderProblem() { log += "dismiss" }
    }

    @Test
    fun threadWithVoiceNotes() = shot("thread") { ChatThreadScreen(voices, Calls()) }

    @Test
    fun `a note shows its length and says who sent it, the controls are named and big enough`() {
        ui { ChatThreadScreen(thread(omarShort, mineShort), Calls()) }
        n("voiceTime-v3").assertIsDisplayed()
        assertEquals("0:03", textOf("voiceTime-v3"))
        d("Lire, Note vocale de Vous, 0:03").assertIsDisplayed()
        d("Lire, Note vocale de Omar Benali, 0:12").assertIsDisplayed()
        // The composer's text field (« Écrire un message ») is the thread's own and not in question here.
        assertEquals(emptyList<String>(), compose.a11yProblems().filterNot { it.startsWith("Écrire un message") })
    }

    @Test
    fun `play, the waveform and the speed ask the owner`() {
        val calls = Calls()
        ui { ChatThreadScreen(thread(mineShort), calls) }
        n("voicePlay-v3").performClick()
        compose.onAllNodesWithTagFirst("voiceSpeed").performClick()
        n("voiceWave-v3").performClick()
        assertEquals("toggle v3", calls.log[0])
        assertEquals("speed", calls.log[1])
        assertEquals("seek v3", calls.log[2].substringBeforeLast(' '))
    }

    private fun androidx.compose.ui.test.junit4.ComposeContentTestRule.onAllNodesWithTagFirst(tag: String) =
        onAllNodes(androidx.compose.ui.test.hasTestTag(tag), useUnmergedTree = true).onFirst()

    @Test
    fun `the note that plays shows pause, where it is and the speed`() {
        playback.value = PlaybackState(key = "v3", phase = PlayPhase.Playing, positionMs = 1_000, speed = 1.5f)
        ui { ChatThreadScreen(thread(omarShort, mineShort), Calls()) }
        d("Pause, Note vocale de Vous, 0:03").assertIsDisplayed()
        assertEquals("0:01", textOf("voiceTime-v3"))
        compose.onAllNodes(androidx.compose.ui.test.hasContentDescription("Vitesse de lecture : 1,5×"), useUnmergedTree = true).onFirst().assertIsDisplayed()
        // The others stay as they were.
        d("Lire, Note vocale de Omar Benali, 0:12").assertIsDisplayed()
        n("voiceWave-v3").assertIsDisplayed()
    }

    @Test
    fun playingNote() {
        playback.value = PlaybackState(key = "v3", phase = PlayPhase.Playing, positionMs = 1_500, speed = 2f)
        shot("playing") { ChatThreadScreen(thread(omarShort, mineShort), Calls()) }
    }

    @Test
    fun `a long transcription is folded to three lines and opens`() {
        ui { ChatThreadScreen(thread(msg(1, omar, 30, note("v1", text = long, words = 62))), Calls()) }
        n("transcript-v1").assertIsDisplayed()
        t("Afficher tout").assertIsDisplayed()
        n("transcriptToggle-v1").performClick()
        t("Réduire").assertIsDisplayed()
        n("transcriptToggle-v1").performClick()
        t("Afficher tout").assertIsDisplayed()
    }

    @Test
    fun `a short transcription is shown whole, with nothing to open`() {
        ui { ChatThreadScreen(thread(mineShort), Calls()) }
        t("Je regarde ça tout de suite.").assertIsDisplayed()
        t("Afficher tout").assertDoesNotExist()
        t("Résumer").assertDoesNotExist()
    }

    @Test
    fun `from 40 words a Résumer is offered, once the summary is there it takes its place`() {
        val calls = Calls()
        ui { ChatThreadScreen(thread(msg(1, omar, 30, note("v1", text = long, words = 62)), msg(4, lea, 5, note("v4", text = long, words = 62, summary = "Point sur la recette de demain : relire le plan de bascule avant 10 h."))), calls) }
        n("summarize-v1").performClick()
        assertEquals(listOf("summarize m1 v1"), calls.log)
        // Only the long note without a summary has the action.
        compose.onAllNodes(androidx.compose.ui.test.hasText("Résumer"), useUnmergedTree = true).assertCountEquals(1)
        n("summary-v4").assertIsDisplayed()
        t("Point sur la recette de demain : relire le plan de bascule avant 10 h.").assertIsDisplayed()
    }

    @Test
    fun `a summary being made and one that failed say so`() {
        var progress by mutableStateOf(SummaryProgress(loading = true))
        ui { ChatThreadScreen(thread(msg(1, omar, 30, note("v1", text = long, words = 62))).copy(summaries = mapOf("v1" to progress)), Calls()) }
        t("Résumé en cours…").assertIsDisplayed()
        progress = SummaryProgress(error = ChatError.SummaryQuota)
        compose.waitForIdle()
        n("summaryError-v1").assertIsDisplayed()
        t("Limite de l’assistant atteinte, réessayez plus tard.").assertIsDisplayed()
        t("Résumer").assertIsDisplayed()
    }

    @Test
    fun `a note being transcribed, one without transcription and an unknown status each read as they are`() {
        val unknown = note("v6").let { it.copy(voice = it.voice!!.copy(transcript = it.voice!!.transcript!!.copy(status = "diarized"))) }
        ui {
            ChatThreadScreen(
                thread(
                    msg(2, lea, 20, note("v2", status = "pending", text = null, words = 0, ms = 4_000)),
                    msg(5, omar, 2, note("v5", status = "unavailable", text = null, words = 0, ms = 45_000)),
                    msg(6, lea, 1, unknown),
                ),
                Calls(),
            )
        }
        n("transcript-pending-v2").assertIsDisplayed()
        t("Transcription…").assertIsDisplayed()
        n("transcript-missing-v5").assertIsDisplayed()
        t("Pas de transcription").assertIsDisplayed()
        // Still playable, nothing shown under it.
        n("voicePlay-v6").assertIsDisplayed()
        n("transcript-v6").assertDoesNotExist()
    }

    @Test
    fun `a playback that failed says so`() {
        playback.value = PlaybackState(key = "v3", phase = PlayPhase.Failed)
        ui { ChatThreadScreen(thread(mineShort), Calls()) }
        t("Lecture impossible.").assertIsDisplayed()
    }

    @Test
    fun `a server without voice notes shows its files as before`() {
        val plain = ChatAttachment("a1", "devis.pdf", "application/pdf", 340_000, null, null, inline = false, url = "/u")
        ui { ChatThreadScreen(thread(msg(1, lea, 5, plain)), Calls()) }
        n("file-a1").assertIsDisplayed()
        n("voicePlay-a1").assertDoesNotExist()
    }

    @Test
    fun `a file or a note the restored server has no more says so, and nothing downloads it`() {
        val calls = Calls()
        var opened = 0
        val actions = object : ChatThreadActions by calls { override fun open(attachment: ChatAttachment) { opened++ } }
        val lost = json.decodeFromString<ChatAttachment>("""{"id":"a1","filename":"plan.png","contentType":"image/png","size":340000,"width":10,"height":10,"inline":false,"url":"/u","voice":null,"missing":true}""")
        ui { ChatThreadScreen(thread(msg(1, lea, 5, lost), msg(2, omar, 3, note("v1").copy(missing = true)), msg(3, omar, 2, note("v2", status = "pending", text = null).copy(missing = true))), actions) }
        assertEquals(3, compose.onAllNodesWithText("Fichier absent de la sauvegarde restaurée", useUnmergedTree = true).fetchSemanticsNodes().size)
        n("file-a1").performClick()
        assertEquals(0, opened)
        n("voicePlay-v1").assertDoesNotExist()
        t("Bonjour, je passe demain matin.").assertIsDisplayed()
        t("Transcription…").assertDoesNotExist()
    }

    // --- The composer ---

    private val empty = thread(msg(1, lea, 5, note("v1")))

    @Test
    fun `with nothing written the microphone is where send was, with text the send button is back`() {
        var draft by mutableStateOf("")
        ui { ChatThreadScreen(empty.copy(draft = draft), Calls()) }
        n("micButton").assertIsDisplayed()
        d("Enregistrer une note vocale").assertIsDisplayed()
        n("chatSendButton").assertDoesNotExist()
        draft = "Salut"
        compose.waitForIdle()
        n("chatSendButton").assertIsDisplayed()
        n("micButton").assertDoesNotExist()
    }

    @Test
    fun composerWithMicrophone() = shot("composer") { ChatThreadScreen(empty, Calls()) }

    private val take = File("take.m4a")

    @Test
    fun `while recording the bar shows the time and the stop and cancel buttons`() {
        val calls = Calls()
        ui { ChatThreadScreen(empty.copy(recorder = RecorderState.Recording(elapsedMs = 83_000, level = 60)), calls) }
        n("recordingBar").assertIsDisplayed()
        t("1:23").assertIsDisplayed()
        d("Enregistrement, 1:23").assertIsDisplayed()
        n("chatInput").assertDoesNotExist()
        n("recordLeft").assertDoesNotExist()
        n("recordStop").performClick()
        n("recordCancel").performClick()
        assertEquals(listOf("stop", "cancel"), calls.log)
        compose.assertAccessible()
    }

    @Test
    fun `the last half minute counts down`() {
        ui { ChatThreadScreen(empty.copy(recorder = RecorderState.Recording(elapsedMs = 280_000)), Calls()) }
        t("Il reste 0:20").assertIsDisplayed()
    }

    @Test
    fun recordingBar() = shot("recording") { ChatThreadScreen(empty.copy(recorder = RecorderState.Recording(elapsedMs = 23_000, level = 55)), Calls()) }

    private val recorded = RecorderState.Recorded(take, 12_000, listOf(10, 30, 60, 90, 70, 40, 20, 50, 80, 45, 25, 10))

    @Test
    fun `a take can be listened to, deleted or sent`() {
        val calls = Calls()
        ui { ChatThreadScreen(empty.copy(recorder = recorded), calls) }
        assertEquals("0:12", textOf("draftTime"))
        n("draftPlay").performClick()
        n("recordSend").performClick()
        n("recordDelete").performClick()
        assertEquals(listOf("draft", "send", "cancel"), calls.log)
        n("recorderNotice").assertDoesNotExist()
        compose.assertAccessible()
    }

    @Test
    fun `the take under listening shows where it is`() {
        playback.value = PlaybackState(key = PlaybackState.DRAFT, phase = PlayPhase.Playing, positionMs = 5_000)
        ui { ChatThreadScreen(empty.copy(recorder = recorded), Calls()) }
        assertEquals("0:05", textOf("draftTime"))
        d("Pause").assertIsDisplayed()
    }

    @Test
    fun recordedBar() = shot("recorded") { ChatThreadScreen(empty.copy(recorder = recorded), Calls()) }

    @Test
    fun `a take cut at a limit says so, and while it goes the buttons wait`() {
        ui { ChatThreadScreen(empty.copy(recorder = recorded.copy(limit = VoiceLimit.Duration)), Calls()) }
        t("Limite de 5 minutes atteinte : l’enregistrement s’est arrêté.").assertIsDisplayed()
        d("Envoyer la note vocale").assertIsDisplayed()
    }

    @Test
    fun `the size limit has its own message and a take being sent shows it`() {
        ui { ChatThreadScreen(empty.copy(recorder = recorded.copy(limit = VoiceLimit.Size), voiceSending = true), Calls()) }
        t("Limite de taille atteinte (8 Mo) : l’enregistrement s’est arrêté.").assertIsDisplayed()
        d("Envoi de la note vocale").assertIsDisplayed()
    }

    @Test
    fun `a refused microphone explains itself, with the way to the settings once it is blocked`() {
        val calls = Calls()
        var state by mutableStateOf<RecorderState>(RecorderState.Problem(RecorderProblem.PermissionDenied))
        ui { ChatThreadScreen(empty.copy(recorder = state), calls) }
        t("Le micro est nécessaire pour enregistrer une note vocale. Autorisez-le, puis réessayez.").assertIsDisplayed()
        n("recorderSettings").assertDoesNotExist()
        n("recorderDismiss").performClick()
        assertEquals(listOf("dismiss"), calls.log)

        state = RecorderState.Problem(RecorderProblem.PermissionBlocked)
        compose.waitForIdle()
        t("Le micro est bloqué pour Plimail. Autorisez-le dans les réglages de l’application, puis réessayez.").assertIsDisplayed()
        n("recorderSettings").assertIsDisplayed()
        t("Réglages").assertIsDisplayed()
        // The microphone is still there to try again.
        n("micButton").assertIsDisplayed()
    }

    @Test
    fun microphoneBlocked() = shot("blocked") { ChatThreadScreen(empty.copy(recorder = RecorderState.Problem(RecorderProblem.PermissionBlocked)), Calls()) }

    @Test
    fun `the other problems of the microphone have their own words`() {
        var state by mutableStateOf<RecorderState>(RecorderState.Problem(RecorderProblem.TooShort))
        ui { ChatThreadScreen(empty.copy(recorder = state), Calls()) }
        t("Enregistrement trop court : maintenez-le un peu plus longtemps.").assertIsDisplayed()
        state = RecorderState.Problem(RecorderProblem.Unavailable)
        compose.waitForIdle()
        t("L’enregistrement n’a pas pu démarrer : le micro est peut-être utilisé par une autre application.").assertIsDisplayed()
    }
}
