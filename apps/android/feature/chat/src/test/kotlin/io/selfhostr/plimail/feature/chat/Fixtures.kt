package io.selfhostr.plimail.feature.chat

const val ME = "11111111-1111-4111-8111-111111111111"
const val LEA = "22222222-2222-4222-8222-222222222222"
const val OMAR = "33333333-3333-4333-8333-333333333333"
const val TEAM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const val DM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

fun member(id: String, name: String?, username: String, role: String = "member", online: Boolean = false, extra: String = "") =
    """{"id":"$id","username":"$username","displayName":${name?.let { "\"$it\"" } ?: "null"},$extra"role":"$role","online":$online}"""

fun conversation(
    id: String,
    kind: String,
    name: String,
    unread: Int = 0,
    last: String? = "2026-12-17T09:30:00.000Z",
    peer: String? = null,
    mentioned: Boolean = false,
    lastMessage: String? = null,
    bots: Boolean? = null,
) = """{"id":"$id","kind":"$kind","name":"$name","peer":${peer ?: "null"},"unread":$unread,"mentioned":$mentioned,${bots?.let { "\"bots\":$it," } ?: ""}
  "lastMessageAt":${last?.let { "\"$it\"" } ?: "null"},"lastReadSeq":"0","lastMessage":${lastMessage ?: "null"}}"""

fun lastOf(author: String?, name: String, excerpt: String, seq: Long = 5) =
    """{"seq":"$seq","authorId":${author?.let { "\"$it\"" } ?: "null"},"authorName":"$name","excerpt":"$excerpt","createdAt":"2026-12-17T09:30:00.000Z"}"""

fun attachment(id: String, name: String, type: String = "image/png", size: Long = 2048, inline: Boolean = true, w: Int? = 640, h: Int? = 480) =
    """{"id":"$id","filename":"$name","contentType":"$type","size":$size,"width":${w ?: "null"},"height":${h ?: "null"},"inline":$inline,
  "url":"/api/chat/conversations/$TEAM/attachments/$id"}"""

fun message(
    id: String,
    seq: Long,
    author: String?,
    name: String,
    text: String,
    at: String = "2026-12-17T09:30:00.000Z",
    conversation: String = TEAM,
    card: String? = null,
    attachments: List<String> = emptyList(),
    reactions: String = "[]",
    gifs: String = "[]",
    editedAt: String? = null,
    deletedAt: String? = null,
    botId: String? = null,
    /** v2.7 `replyTo`: null leaves the key out (a server without replies), `"null"` is the JSON null, else the object. */
    reply: String? = null,
    parentId: String? = null,
) = """{"id":"$id","seq":"$seq","conversationId":"$conversation",${botId?.let { "\"botId\":\"$it\"," } ?: ""}"authorId":${author?.let { "\"$it\"" } ?: "null"},"authorName":"$name",
  "webhookId":null,"webhook":false,"text":"$text","card":${card ?: "null"},"mentions":[],"createdAt":"$at",
  "attachments":[${attachments.joinToString(",")}],"reactions":$reactions,"gifs":$gifs,
  "editedAt":${editedAt?.let { "\"$it\"" } ?: "null"},"deletedAt":${deletedAt?.let { "\"$it\"" } ?: "null"}${reply?.let { ""","replyTo":$it""" } ?: ""}${parentId?.let { ""","parentId":"$it"""" } ?: ""}}"""

fun page(vararg messages: String, hasMore: Boolean = false) = """{"messages":[${messages.joinToString(",")}],"hasMore":$hasMore}"""

const val ME_IN_ORG = """{"org":{"id":"o1","name":"Atelier Lac"},"role":"member","userId":"$ME",
  "features":{"gifs":false,"maxAttachmentBytes":26214400},"unreadTotal":0}"""
const val ME_ADMIN = """{"org":{"id":"o1","name":"Atelier Lac"},"role":"admin","userId":"$ME",
  "features":{"gifs":true,"maxAttachmentBytes":1000},"unreadTotal":4}"""
const val ME_NO_ORG = """{"org":null,"role":null,"userId":"$ME"}"""

/** The chat's pickers, faked: a uri maps to the file it would give. */
internal class FakeFiles(private val files: Map<String, PickedFile> = emptyMap(), private val photo: ByteArray = byteArrayOf(1, 2, 3)) : ChatFiles {
    val photoCalls = mutableListOf<String>()

    override suspend fun describe(uri: String): PickedFile = files[uri] ?: throw java.io.FileNotFoundException(uri)

    override suspend fun photoJpeg(uri: String): ByteArray {
        photoCalls += uri
        return photo
    }
}

internal fun pickedFile(name: String, mime: String, bytes: ByteArray) = PickedFile(name, mime, bytes.size.toLong()) { java.io.ByteArrayInputStream(bytes) }

// --- Voice notes: the microphone and the player, faked ---

/** No microphone: the thread's other tests never record. */
internal object NoVoiceCapture : VoiceCaptureFactory {
    override fun create(onLimit: (VoiceLimit) -> Unit): VoiceCapture = throw UnsupportedOperationException("no microphone")
}

/** A capture that writes [bytes] bytes and says what the microphone hears: [peaks] one per tick. */
internal class FakeCapture(
    override val file: java.io.File,
    val onLimit: (VoiceLimit) -> Unit,
    private val peaks: () -> Int,
    private val failStart: Boolean = false,
    private val stopOk: Boolean = true,
) : VoiceCapture {
    var bytes = 0L
    var started = false
    var stopped = false
    var discarded = false

    override fun start() {
        if (failStart) throw java.io.IOException("microphone busy")
        started = true
        file.writeBytes(ByteArray(8) { it.toByte() })
    }

    override fun amplitude(): Int = peaks()

    override fun size(): Long = bytes

    override fun stop(): Boolean {
        stopped = true
        return stopOk
    }

    override fun discard() {
        discarded = true
        file.delete()
    }
}

internal class FakeCaptureFactory(private val dir: java.io.File, var peaks: () -> Int = { 16384 }, var failStart: Boolean = false, var stopOk: Boolean = true, val clock: () -> Long = { 0L }) : VoiceCaptureFactory {
    override fun now(): Long = clock()

    val takes = mutableListOf<FakeCapture>()

    override fun create(onLimit: (VoiceLimit) -> Unit): VoiceCapture =
        FakeCapture(java.io.File(dir, "take-${takes.size}.m4a"), onLimit, { peaks() }, failStart, stopOk).also { takes += it }
}

internal class FakeAudioPlayer : AudioPlayer {
    var file: java.io.File? = null
    var playing = false
    var released = false
    var currentSpeed = 0f
    var position = 0L
    var done: () -> Unit = {}
    var error: () -> Unit = {}

    /** A seek that came before [prepare] ended: a real MediaPlayer refuses it. */
    var seekedBeforePrepared = false
    var prepared = false

    /** What happens on the main thread while the player prepares on the IO one. */
    var whilePreparing: () -> Unit = {}

    override fun prepare(file: java.io.File, onDone: () -> Unit, onError: () -> Unit) {
        whilePreparing()
        prepared = true
        this.file = file
        done = onDone
        error = onError
    }

    override fun start(speed: Float) {
        playing = true
        this.currentSpeed = speed
    }

    override fun pause() {
        playing = false
    }

    override fun seekTo(ms: Long) {
        if (!prepared) seekedBeforePrepared = true
        position = ms
    }

    override fun positionMs(): Long = position

    override fun setSpeed(speed: Float) {
        this.currentSpeed = speed
    }

    override fun release() {
        released = true
        playing = false
    }
}

internal class FakeAudioPlayers : AudioPlayerFactory {
    val players = mutableListOf<FakeAudioPlayer>()
    var onCreate: (FakeAudioPlayer) -> Unit = {}

    override fun create(): AudioPlayer = FakeAudioPlayer().also { players += it; onCreate(it) }
}

/** A player that nothing starts: for thread tests that do not listen. */
internal fun idlePlayback() = VoicePlayback(FakeAudioPlayers(), kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Job()))

fun voiceAttachment(
    id: String,
    status: String = "done",
    text: String? = "Bonjour, je passe demain matin.",
    words: Int = 6,
    summary: String? = null,
    durationMs: Long = 12_000,
    waveform: String = "[10,40,80,40,10]",
) = """{"id":"$id","filename":"note-vocale.m4a","contentType":"audio/mp4","size":48000,"width":null,"height":null,"inline":false,
  "url":"/api/chat/conversations/$TEAM/attachments/$id",
  "voice":{"durationMs":$durationMs,"waveform":$waveform,"transcript":{"status":"$status","text":${text?.let { "\"$it\"" } ?: "null"},"language":"fr","words":$words,"summary":${summary?.let { "\"$it\"" } ?: "null"}}}}"""
