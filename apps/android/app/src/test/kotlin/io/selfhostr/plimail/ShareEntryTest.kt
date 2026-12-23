package io.selfhostr.plimail

import android.app.Application
import android.content.ComponentName
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.pm.ProviderInfo
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import io.selfhostr.plimail.core.ui.share.Outgoing
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SkipReason
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import java.io.File

/** Another app's provider, which says what it wants about its files. */
class OutsideProvider : ContentProvider() {
    override fun onCreate() = true

    override fun query(uri: Uri, p: Array<out String>?, s: String?, a: Array<out String>?, o: String?): Cursor =
        MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)).apply { addRow(arrayOf<Any>("../../" + uri.lastPathSegment, 1)) }

    override fun getType(uri: Uri): String = "image/png"

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (uri.lastPathSegment == "denied.txt") throw SecurityException("no grant")
        val file = File.createTempFile("outside", null).apply { writeText(if (uri.lastPathSegment == "empty.txt") "" else "bonjour") }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, s: String?, a: Array<out String>?) = 0
    override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<out String>?) = 0
}

/** Never answers: not even its file's name (`com.hang`), or never opens it (`com.hang.open`). */
class HangingProvider : ContentProvider() {
    override fun onCreate() = true

    override fun query(uri: Uri, p: Array<out String>?, s: String?, a: Array<out String>?, o: String?): Cursor? {
        if (uri.authority == "com.hang") Thread.sleep(8_000)
        return null
    }

    override fun getType(uri: Uri) = "text/plain"
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor? {
        Thread.sleep(8_000)
        return null
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, s: String?, a: Array<out String>?) = 0
    override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<out String>?) = 0
}

/** Gives its file once [gate] opens; `refused` never. */
class SlowProvider : ContentProvider() {
    override fun onCreate() = true
    override fun query(uri: Uri, p: Array<out String>?, s: String?, a: Array<out String>?, o: String?): Cursor? = null
    override fun getType(uri: Uri) = "video/mp4"
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        gate.await()
        if (uri.lastPathSegment == "refused") throw SecurityException("the grant ended with the activity")
        return ParcelFileDescriptor.open(File.createTempFile("slow", null).apply { writeText("bonjour") }, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, s: String?, a: Array<out String>?) = 0
    override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<out String>?) = 0

    companion object {
        @Volatile
        var gate = java.util.concurrent.CountDownLatch(0)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ShareEntryTest {
    private val context get() = ApplicationProvider.getApplicationContext<Application>()
    private val store get() = ShareStore.of(context)

    @Before
    fun provider() {
        if (!WorkManager.isInitialized()) WorkManager.initialize(context, Configuration.Builder().build())
        Robolectric.buildContentProvider(OutsideProvider::class.java).create(
            ProviderInfo().apply {
                authority = "com.other.files"
                packageName = "com.other"
                name = OutsideProvider::class.java.name
                grantUriPermissions = true
            },
        )
    }

    private fun outside(name: String) = Uri.parse("content://com.other.files/$name")

    private fun send(vararg uris: Uri) = Intent(Intent.ACTION_SEND_MULTIPLE).setType("*/*").putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris.toList()))

    /** Starts the entry activity as the system does, and waits for its copy. */
    private fun open(intent: Intent): Intent? {
        val controller = Robolectric.buildActivity(ShareEntryActivity::class.java, intent).setup()
        val end = System.currentTimeMillis() + 10_000
        while (!controller.get().isFinishing && System.currentTimeMillis() < end) {
            Thread.sleep(10)
            ShadowLooper.idleMainLooper()
        }
        assertTrue("the entry activity finishes", controller.get().isFinishing)
        val started = shadowOf(context).nextStartedActivity
        controller.pause().stop().destroy()
        return started
    }

    private fun resolve(action: String, type: String?) = context.packageManager.queryIntentActivities(
        Intent(action).setType(type).addCategory(Intent.CATEGORY_DEFAULT), PackageManager.MATCH_DEFAULT_ONLY,
    ).map { it.activityInfo.name }

    @Test
    fun `a share of any type resolves to the entry activity only`() {
        for (type in listOf("text/plain", "image/jpeg", "application/pdf", "*/*")) {
            assertEquals(listOf(ShareEntryActivity::class.java.name), resolve(Intent.ACTION_SEND, type))
            assertEquals(listOf(ShareEntryActivity::class.java.name), resolve(Intent.ACTION_SEND_MULTIPLE, type))
        }
    }

    @Test
    fun `the entry is outside the app's task and the recents, MainActivity takes no share`() {
        val info = context.packageManager.getActivityInfo(ComponentName(context, ShareEntryActivity::class.java), 0)
        assertTrue(info.flags and ActivityInfo.FLAG_EXCLUDE_FROM_RECENTS != 0)
        assertTrue(info.taskAffinity.isNullOrEmpty())
        val main = context.packageManager.getActivityInfo(ComponentName(context, MainActivity::class.java), PackageManager.GET_META_DATA)
        assertNotNull(main.metaData.getInt("android.app.shortcuts").takeIf { it != 0 })
    }

    @Test
    fun `copies the files and passes nothing of the intent`() {
        val started = open(send(outside("photo.png"), outside("b.txt")).putExtra(Intent.EXTRA_SUBJECT, "Titre\nX").putExtra("secret", "leak").putExtra(Intent.EXTRA_SHORTCUT_ID, "c1"))!!
        assertEquals(MainActivity::class.java.name, started.component?.className)
        assertNull(started.data)
        assertNull(started.clipData)
        assertNull(started.extras)
        val item = store.items.value.single()
        assertEquals("Titre X", item.subject)
        assertEquals("c1", item.target)
        assertEquals(listOf("photo.png", "b.txt"), item.files.map { it.name })
        assertEquals(listOf(7L, 7L), item.files.map { it.size })
        // Declared as a picture, but its bytes are not one.
        assertEquals("application/octet-stream", item.files[0].type)
        assertEquals("bonjour", store.file(item.id, "f0").readText())
        assertTrue(item.toOpen)
        assertNull(item.owner)
    }

    @Test
    fun `text and a link are shared as they are`() {
        assertNotNull(open(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "https://b.ch\u0000").putExtra(Intent.EXTRA_TITLE, "Page")))
        val item = store.items.value.single()
        assertEquals("https://b.ch", item.text)
        assertEquals("Page", item.subject)
    }

    @Test
    fun `Plimail's own files and paths are refused, with nothing left behind`() {
        val own = context.packageName
        val hostile = listOf(
            "file:///data/data/$own/shared_prefs/plimail.push.xml", "file:///proc/self/maps",
            "content://$own.attachments/attachments/x.pdf", "content://0@$own.attachments/attachments/x.pdf",
            "content://10@$own.androidx-startup/x", "android.resource://$own/raw/notify_mail", "content:opaque", "content:///x", "CONTENT://com.other.files/a.txt", "x",
        ).map(Uri::parse)
        for (uri in hostile) {
            assertFalse("$uri", ShareImport(context, store).accepted(uri))
            assertNull("$uri", open(Intent(Intent.ACTION_SEND).setType("*/*").putExtra(Intent.EXTRA_STREAM, uri)))
        }
        assertNull(open(send(*hostile.toTypedArray())))
        assertTrue(File(context.noBackupFilesDir, "shares").list().orEmpty().isEmpty())
    }

    @Test
    fun `extras of the wrong kind or another action share nothing`() {
        assertNull(open(Intent(Intent.ACTION_SEND).setType("*/*").putExtra(Intent.EXTRA_STREAM, "file:///x").putExtra(Intent.EXTRA_TEXT, 3)))
        assertNull(open(Intent(Intent.ACTION_SEND).setType("*/*")))
        assertNull(open(Intent(Intent.ACTION_VIEW, outside("a.txt")).putExtra(Intent.EXTRA_TEXT, "x")))
    }

    @Test
    fun `what cannot be read is said, the rest goes`() = runBlocking {
        val request = ShareRequest.parse(send(outside("denied.txt"), outside("empty.txt"), Uri.parse("file:///x/y.txt"), outside("ok.txt")))!!
        val item = ShareImport(context, store).copied(request)
        assertEquals(listOf("ok.txt"), item.files.map { it.name })
        assertEquals(listOf(SkipReason.Unreadable, SkipReason.Empty, SkipReason.Refused), item.skipped.map { it.reason })
    }

    @Test
    fun `the real size counts, and the number of files is bounded`() = runBlocking {
        val large = ShareImport(context, store, maxFile = 6).copied(ShareRequest("mot", files = listOf(outside("a.txt"))))
        assertEquals(SkipReason.TooLarge, large.skipped.single().reason)
        assertFalse(store.file(large.id, "f0").exists())
        val many = ShareImport(context, store).copied(ShareRequest(files = (0..100).map { outside("$it.txt") }))
        assertEquals(ShareImport.MAX_FILES, many.files.size)
        assertEquals(SkipReason.TooMany, many.skipped.single().reason)
    }

    private suspend fun ShareImport.copied(request: ShareRequest) = store.item((run(request) as ShareCopied.Item).id)!!

    @Test
    fun `all the shares together are bounded, and the refusal says why`() = runBlocking {
        val small = ShareStore(File(context.cacheDir, "bounded"), maxBytes = 10)
        val first = ShareImport(context, small).run(ShareRequest(files = listOf(outside("a.txt"), outside("b.txt")))) as ShareCopied.Item
        assertEquals(listOf(SkipReason.StoreFull), small.item(first.id)!!.skipped.map { it.reason })
        assertEquals(ShareCopied.Nothing(SkipReason.StoreFull), ShareImport(context, small).run(ShareRequest(files = listOf(outside("c.txt")))))
        small.delete(first.id)
        assertTrue(ShareImport(context, small).run(ShareRequest(files = listOf(outside("c.txt")))) is ShareCopied.Item)
    }

    @Test
    fun `a copy made before the activity was killed is not made twice`() {
        val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "bonjour")
        val first = Robolectric.buildActivity(ShareEntryActivity::class.java, intent).create()
        val end = System.currentTimeMillis() + 10_000
        while (store.items.value.isEmpty() && System.currentTimeMillis() < end) Thread.sleep(10)
        repeat(20) { Thread.sleep(10); ShadowLooper.idleMainLooper() }
        val state = android.os.Bundle()
        first.saveInstanceState(state)
        // The process dies here: the first instance is never destroyed.
        val again = Robolectric.buildActivity(ShareEntryActivity::class.java, intent).setup(state)
        ShadowLooper.idleMainLooper()
        assertTrue(again.get().isFinishing)
        assertEquals(1, store.items.value.size)
    }

    @Test
    fun `an app that stops answering ends the copy, not the screen`() = runBlocking {
        hanging()
        val result = ShareImport(context, store, patienceMs = 300).run(ShareRequest(files = listOf("a", "b").map { Uri.parse("content://com.hang.open/$it") }))
        assertEquals(ShareCopied.Nothing(SkipReason.Timeout), result)
        assertTrue(File(context.noBackupFilesDir, "shares").list().orEmpty().isEmpty())
    }

    @Test
    fun `cancelling a copy whose source never answers ends it at once`() = runBlocking {
        hanging()
        for (authority in listOf("com.hang", "com.hang.open")) {
            val job = CoroutineScope(Dispatchers.Default).async { ShareImport(context, store).run(ShareRequest(files = listOf(Uri.parse("content://$authority/x")))) }
            Thread.sleep(1_000)
            assertTrue("$authority: the copy was over before the cancel", job.isActive)
            job.cancel()
            assertEquals("$authority: still blocked after the cancel", true, withTimeoutOrNull(2_000) { job.join(); true })
            assertTrue(File(context.noBackupFilesDir, "shares").list().orEmpty().isEmpty())
        }
    }

    private fun hanging() = listOf("com.hang", "com.hang.open").forEach { authority ->
        Robolectric.buildContentProvider(HangingProvider::class.java).create(
            ProviderInfo().also { it.authority = authority; it.packageName = "com.hang"; it.name = HangingProvider::class.java.name; it.grantUriPermissions = true },
        )
    }

    @Test
    fun `a share taken over by the app survives the entry activity`() {
        val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "bonjour")
        // Created only: the user left the source app during the copy.
        val controller = Robolectric.buildActivity(ShareEntryActivity::class.java, intent).create()
        val end = System.currentTimeMillis() + 10_000
        while (store.items.value.isEmpty() && System.currentTimeMillis() < end) Thread.sleep(10)
        repeat(20) { Thread.sleep(10); ShadowLooper.idleMainLooper() }
        // Plimail opened from its icon meanwhile showed it; the user sends it, offline.
        val id = store.items.value.single().id
        assertTrue(store.open(id, "me"))
        store.update(id) { it.copy(outgoing = Outgoing("Léa", "c1", waiting = true)) }
        controller.get().finish()
        controller.destroy()
        assertNotNull("the queued share was deleted", store.item(id))
    }

    private fun wait(what: String, condition: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (!condition()) {
            assertTrue(what, System.currentTimeMillis() < end)
            Thread.sleep(10)
            ShadowLooper.idleMainLooper()
        }
    }

    private fun notices() = shadowOf(context.getSystemService(android.app.NotificationManager::class.java)).allNotifications
        .map { it.extras.getCharSequence(android.app.Notification.EXTRA_TITLE).toString() }

    /** The user goes home during the copy: the system destroys the activity, which is not in the recents. */
    private fun leftDuring(uri: Uri): org.robolectric.android.controller.ActivityController<ShareEntryActivity> {
        shadowOf(context).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        val controller = Robolectric.buildActivity(ShareEntryActivity::class.java, send(uri)).setup()
        assertFalse(controller.get().isFinishing)
        controller.pause().stop()
        controller.get().finish()
        controller.destroy()
        return controller
    }

    @Test
    fun `home during the copy - it goes on, and the user is called back`() {
        SlowProvider.gate = java.util.concurrent.CountDownLatch(1)
        slow()
        leftDuring(Uri.parse("content://com.slow/film.mp4"))
        assertTrue(store.items.value.isEmpty())
        SlowProvider.gate.countDown()
        wait("the copy ends") { notices().isNotEmpty() }
        assertEquals("film.mp4", store.items.value.single().files.single().name)
        assertTrue(store.items.value.single().toOpen)
        assertEquals(listOf("Votre partage est prêt : choisissez à qui l’envoyer"), notices())
        assertFalse(store.lost.value)
    }

    @Test
    fun `home during a copy that then fails - the app says so at its next opening`() {
        SlowProvider.gate = java.util.concurrent.CountDownLatch(1)
        slow()
        leftDuring(Uri.parse("content://com.slow/refused"))
        assertFalse(store.lost.value)
        SlowProvider.gate.countDown()
        wait("said") { store.lost.value }
        assertTrue(store.items.value.isEmpty())
        store.lostSeen()
    }

    @Test
    fun `back gives the share up, without a word`() {
        SlowProvider.gate = java.util.concurrent.CountDownLatch(1)
        slow()
        val controller = Robolectric.buildActivity(ShareEntryActivity::class.java, send(Uri.parse("content://com.slow/a"))).setup()
        controller.get().onBackPressedDispatcher.onBackPressed()
        assertTrue(controller.get().isFinishing)
        controller.pause().stop().destroy()
        SlowProvider.gate.countDown()
        wait("nothing stays") { File(context.noBackupFilesDir, "shares").list().orEmpty().isEmpty() }
        assertFalse(store.lost.value)
        assertTrue(notices().isEmpty())
    }

    private fun slow() = Robolectric.buildContentProvider(SlowProvider::class.java).create(
        ProviderInfo().also { it.authority = "com.slow"; it.packageName = "com.slow"; it.name = SlowProvider::class.java.name; it.grantUriPermissions = true },
    )

    @Test
    fun `opens only signed in and unlocked`() {
        assertTrue(canDeliverShare(signedIn = true, locked = false))
        assertFalse(canDeliverShare(signedIn = true, locked = true))
        assertFalse(canDeliverShare(signedIn = false, locked = false))
    }
}
