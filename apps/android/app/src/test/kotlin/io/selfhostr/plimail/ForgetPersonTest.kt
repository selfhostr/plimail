package io.selfhostr.plimail

import okhttp3.mockwebserver.QueueDispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.OkHttpClient
import okhttp3.Request
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.PictureCache
import android.app.AlarmManager
import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.ShortcutManager
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthModule
import io.selfhostr.plimail.core.auth.KeptMove
import io.selfhostr.plimail.core.auth.MoveKind
import io.selfhostr.plimail.core.auth.MoveOriginal
import io.selfhostr.plimail.core.auth.MoveResumer
import io.selfhostr.plimail.core.auth.ConversationGrouping
import io.selfhostr.plimail.core.auth.InMemoryConversationGroupingPrefs
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.database.RoomMailCache
import io.selfhostr.plimail.core.designsystem.DecorationSource
import io.selfhostr.plimail.core.push.FcmTokens
import io.selfhostr.plimail.core.push.InMemoryPushStore
import io.selfhostr.plimail.core.push.PushAppInfo
import io.selfhostr.plimail.core.push.PushRegistrar
import io.selfhostr.plimail.core.push.PushRelayClient
import io.selfhostr.plimail.core.push.PushState
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.agenda.AgendaClock
import io.selfhostr.plimail.feature.agenda.AgendaOpenRequests
import io.selfhostr.plimail.feature.agenda.AlarmReminderScheduler
import io.selfhostr.plimail.feature.agenda.EventToOpen
import io.selfhostr.plimail.feature.agenda.SharedPreferencesAgendaViewStore
import io.selfhostr.plimail.feature.chat.RecentChat
import io.selfhostr.plimail.feature.chat.RecentChats
import io.selfhostr.plimail.feature.compose.DraftRef
import io.selfhostr.plimail.feature.compose.HeldEntry
import io.selfhostr.plimail.feature.compose.LocalDraft
import io.selfhostr.plimail.feature.compose.LocalDraftStoreModule
import io.selfhostr.plimail.feature.compose.PrefsHeldSendStore
import io.selfhostr.plimail.feature.compose.PrefsRecipientCache
import io.selfhostr.plimail.feature.compose.Recipient
import io.selfhostr.plimail.feature.compose.DraftFinder
import io.selfhostr.plimail.feature.compose.SendWatcher
import io.selfhostr.plimail.feature.compose.scheduled.ScheduledRepository
import io.selfhostr.plimail.feature.compose.scheduled.PrefsTakeBackStore
import io.selfhostr.plimail.feature.compose.scheduled.ScheduledSends
import io.selfhostr.plimail.feature.compose.scheduled.TakeBack
import io.selfhostr.plimail.feature.maillist.PrefsRecentSearches
import io.selfhostr.plimail.feature.maillist.data.FaviconCache
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.core.ui.SecretClipboard
import io.selfhostr.plimail.core.ui.secretClip
import io.selfhostr.plimail.feature.widgets.AgendaSnapshot
import io.selfhostr.plimail.feature.widgets.AgendaWidgetStore
import io.selfhostr.plimail.feature.widgets.WidgetEvent
import kotlinx.coroutines.CoroutineScope
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.UnfinishedMoves
import io.selfhostr.plimail.feature.agenda.AgendaNotice
import io.selfhostr.plimail.feature.agenda.AgendaNotices
import io.selfhostr.plimail.feature.contacts.ContactNotice
import io.selfhostr.plimail.feature.contacts.ContactNotices
import io.selfhostr.plimail.feature.contacts.phone.PhoneContacts
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.lang.reflect.Proxy
import java.time.Clock
import java.time.ZonedDateTime

/** Everything the app keeps about someone outside the database, filled in as they use it, then looked for after they left. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ForgetPersonTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val mock = MockServer(token = "plmd_t")
    private val sessions = SessionRepository(InMemorySessionStore(), mock.current)
    private val pushStore = InMemoryPushStore(PushState.fresh())
    private val storage = RoomMailCache.open(context)
    private val pictures = PictureCache(File(context.cacheDir, PictureCache.FOLDER))
    private val pictureCalls = pictures.over(PlimailHttp.client(mock.current))
    private val reminders = AlarmReminderScheduler(context, mock.api<CalendarApi>(), AgendaClock { ZonedDateTime.now() })
    private val agenda = SharedPreferencesAgendaViewStore(context)
    private val requests = AgendaOpenRequests()
    private val recipients = PrefsRecipientCache(context)
    private val searches = PrefsRecentSearches(context)
    private val heldSends = PrefsHeldSendStore(context)
    private val written = LocalDraftStoreModule.localDraftStore(context)
    private val undo = UndoCenter()
    private var picturesReset = 0
    private val decorations = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(DecorationSource::class.java)) { _, method, _ ->
        if (method.name == "reset") picturesReset++
        null
    } as DecorationSource
    private val fcm = object : FcmTokens {
        override val available = false
        override suspend fun token() = throw IllegalStateException()
        override suspend fun delete() = Unit
    }
    private val takeBacks = PrefsTakeBackStore(context)
    private val sends = SendWatcher({ error("no question is asked") }, undo, CoroutineScope(Job()), 1, 1, heldSends, written)
    private val movesJob = kotlinx.coroutines.SupervisorJob()
    private val moves = UnfinishedMoves(CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined + movesJob))
    private val agendaNotices = AgendaNotices()
    private val contactNotices = ContactNotices()
    private val keptMoves = AuthModule.keptMoves(context, sessions)
    private val lock = AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC(), moves = keptMoves)
    private val phoneContacts = PhoneContacts(context, sessions, mock.api(), mock.api())
    private val forget = ForgetPerson(
        context,
        lock,
        MailRepository(mock.api(), mock.api(), mock.api(), storage, TestNetwork(), ConversationGrouping(InMemoryConversationGroupingPrefs(), mock.api(), mock.api()), pictures = pictures),
        PushRegistrar(mock.api(), mock.api(), PushRelayClient(), pushStore, fcm, mock.current, PushAppInfo("0", "fr-CH")),
        reminders, agenda, requests, recipients, searches, RecentChats(), decorations, FaviconCache(mock.api()), undo, SecretClipboard(context),
        sends,
        ScheduledSends(ScheduledRepository(mock.api(), mock.api(), OkHttpClient()), { _, _ -> error("nothing is uploaded") }, TestNetwork(), undo, sends, DraftFinder(mock.api(), mock.api()), takeBacks, context),
        moves, agendaNotices, contactNotices, keptMoves,
        MoveResumer(keptMoves, sessions, lock, { true }, CreateTimes(0, emptyList()), emptySet(), TestNetwork()),
        phoneContacts,
    )
    private val notifications = context.getSystemService(NotificationManager::class.java)

    @After
    fun close() {
        storage.close()
        mock.close()
    }

    private fun notify(tag: String?, id: Int) =
        notifications.notify(tag, id, Notification.Builder(context, "c").setSmallIcon(android.R.drawable.ic_menu_agenda).setContentTitle(MARK).build())

    /** The photo of someone, from the phone or else from the server. */
    private fun photo() {
        mock.server.enqueue(MockResponse().setHeader("Content-Type", "image/png").setHeader("Cache-Control", "private, max-age=86400").setBody(MARK))
        val before = mock.server.requestCount
        pictureCalls.newCall(Request.Builder().url("http://plimail.invalid/api/chat/photos/u1").build()).execute().use { it.body!!.bytes() }
        if (mock.server.requestCount == before) mock.server.dispatcher = QueueDispatcher()
    }

    private suspend fun use() {
        photo()
        notifications.createNotificationChannel(NotificationChannel("c", "c", NotificationManager.IMPORTANCE_LOW))
        val soon = ZonedDateTime.now().plusHours(1).toInstant()
        mock.enqueueJson(200, """{"reminders":[{"key":"$MARK","eventId":"e","calendarId":"c","recurrenceId":null,"summary":"$MARK","location":null,"allDay":false,"start":"$soon","end":"$soon","at":"$soon"}]}""")
        assertTrue(reminders.sync())
        agenda.later = mapOf(MARK to 1L)
        requests.open(EventToOpen(MARK, null, "2026-12-07"))
        recipients.remember(listOf(Recipient("$MARK@exemple.ch", MARK)))
        searches.save(listOf(MARK))
        heldSends.put(HeldEntry(HeldEntry.Kind.Failed, "p-$MARK", DraftRef(7, "Drafts", "a-$MARK")))
        takeBacks.put(TakeBack("s1", "a1", MARK, listOf("$MARK@exemple.ch"), 1))
        val id = java.util.UUID.randomUUID().toString()
        assertTrue(written.hold(id, written.generation) && written.put(LocalDraft(id, 1, body = MARK)))
        AgendaWidgetStore(context).save(AgendaSnapshot(1, listOf(WidgetEvent("e", MARK, start = 1, end = 2, allDay = false)), null))
        storage.putValue("k", null, MARK)
        listOf("attachments/m1/2/$MARK.pdf", "attachments/chat/k/$MARK.pdf", "voice/$MARK.m4a", "later/$MARK").forEach {
            File(context.cacheDir, it).apply { parentFile!!.mkdirs() }.writeText(MARK)
        }
        ShareShortcuts.apply(context, ShortcutPlan.Publish(listOf(RecentChat("c1", MARK))))
        undo.hold(ToastText(0), listOf(MARK)) {}
        agendaNotices.say(AgendaNotice(AgendaNotice.Kind.Removed, MARK))
        contactNotices.say(ContactNotice(ContactNotice.Kind.Removed, MARK))
        CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined).launch { moves.toTheEnd({}) { kotlinx.coroutines.awaitCancellation() } }
        notify("reminder:$MARK", 1)
        notify(null, 7)
        notify("share:share-held", 5)
    }

    /** The files of the app that hold the mark, in their name or in their bytes. */
    private fun traces(): List<String> = File(context.applicationInfo.dataDir).walk()
        .filter { it.isFile && (MARK in it.path || MARK in it.readBytes().toString(Charsets.ISO_8859_1)) }.map { it.path }.toList()

    @Test
    fun `nothing of the person is left`() = runBlocking {
        use()
        assertTrue(traces().size >= 10)
        assertTrue(movesJob.children.any { it.isActive })
        forget.forget()
        assertEquals(emptyList<String>(), traces())
        assertEquals(0, shadowOf(context.getSystemService(AlarmManager::class.java)).scheduledAlarms.size)
        assertEquals(listOf("share:share-held"), notifications.activeNotifications.map { it.tag })
        assertEquals(0, context.getSystemService(ShortcutManager::class.java).dynamicShortcuts.size)
        assertEquals(emptyList<Recipient>(), recipients.matches(MARK, 8))
        assertEquals(emptyList<HeldEntry>(), heldSends.all())
        assertEquals(emptyList<TakeBack>(), takeBacks.all())
        assertNull(requests.pending.value)
        assertEquals(emptyList<AgendaNotice>(), agendaNotices.all.value)
        assertEquals(emptyList<ContactNotice>(), contactNotices.all.value)
        assertTrue(movesJob.children.none { it.isActive })
        assertNull(undo.toast.value)
        assertNull(pushStore.state)
        assertEquals(1, picturesReset)
        // The folder of the pictures is open: emptied of them, and ready for the next person.
        assertEquals(listOf(PictureCache.FOLDER), context.cacheDir.list()!!.toList())
        photo()
        val asked = mock.server.requestCount
        photo()
        assertEquals("kept again after the erase", asked, mock.server.requestCount)
        // What each file of preferences may still hold, by key: a new one must be thought about.
        val left = File(context.applicationInfo.dataDir, "shared_prefs").list().orEmpty().map { it.removeSuffix(".xml") }
            .associateWith { context.getSharedPreferences(it, Context.MODE_PRIVATE).all.keys }.filterValues { it.isNotEmpty() }
        assertEquals(mapOf("agenda" to setOf("later"), "agenda_widgets" to setOf("tick"), "mail_search" to setOf("recentSearches")), left)
        assertEquals("", context.getSharedPreferences("mail_search", Context.MODE_PRIVATE).getString("recentSearches", null))
        assertEquals(emptyMap<String, Long>(), agenda.later)
    }

    @Test
    fun `a sign-out, a refused session and another account all forget, a new token does not`() = runBlocking {
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined + kotlinx.coroutines.SupervisorJob())
        val server = mock.server.url("/").toString()
        fun gone() {
            val end = System.currentTimeMillis() + 10_000
            while (picturesReset == 0 && System.currentTimeMillis() < end) Thread.sleep(10)
            assertEquals(emptyList<String>(), searches.load())
            picturesReset = 0
            searches.save(listOf(MARK))
        }
        sessions.signedIn(StoredSession(server, "t1", "d", "first"))
        forget.follow(sessions.state, scope)
        searches.save(listOf(MARK))
        assertTrue(sessions.tokenRefreshed(sessions.session!!, "t2", null, 1))
        assertEquals(listOf(MARK), searches.load())
        sessions.signedIn(StoredSession(server, "t3", "d", "second"))
        gone()
        sessions.signOut()
        gone()
        sessions.signedIn(StoredSession(server, "t4", "d", "second"))
        assertEquals(listOf(MARK), searches.load())
        // Refused by the server, no screen there.
        mock.current.onInvalidToken?.invoke("t4")
        gone()
        assertFalse(sessions.session != null)
    }

    @Test
    fun `what was being moved waits for the same person, and goes with a sign-out or somebody else`() = runBlocking {
        val scope = CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined + kotlinx.coroutines.SupervisorJob())
        val server = mock.server.url("/").toString()
        val folder = File(context.filesDir, "kept_moves")
        fun files() = folder.walk().filter { it.isFile }.toList()
        fun gone() = assertTrue(files().isEmpty())
        suspend fun keep() {
            val id = java.util.UUID.randomUUID().toString()
            assertTrue(keptMoves.hold(id))
            assertTrue(keptMoves.put(KeptMove(id, sessions.state.value.shareOwner!!, MoveKind.Event, MARK, 1, MoveOriginal("e1"), JsonPrimitive(MARK), null)))
            assertEquals(1, files().size)
        }
        forget.follow(sessions.state, scope)
        sessions.signedIn(StoredSession(server, "t1", "d", "first"))
        keep()
        mock.current.onInvalidToken?.invoke("t1")
        assertFalse(sessions.session != null)
        assertEquals(emptyList<KeptMove>(), keptMoves.all())
        assertEquals(1, files().size)
        sessions.signedIn(StoredSession(server, "t2", "d", "first"))
        assertEquals(MARK, keptMoves.all().single().title)
        // Refused again, and somebody else signs in.
        mock.current.onInvalidToken?.invoke("t2")
        sessions.signedIn(StoredSession(server, "t3", "d", "second"))
        gone()
        // The same name on another server is somebody else.
        keep()
        sessions.signedIn(StoredSession("https://mail.example.org/", "t4", "d", "second"))
        gone()
        keep()
        lock.leave { }
        gone()
    }

    @Test
    fun `the contacts shown in the phone go with the person`() = runBlocking {
        shadowOf(context).grantPermissions(android.Manifest.permission.WRITE_CONTACTS)
        val accounts = android.accounts.AccountManager.get(context)
        // The type the manifest declares, else Android would refuse the account.
        val type = context.getString(R.string.phone_contacts_account_type)
        assertEquals(context.packageName, type)
        sessions.signedIn(StoredSession(mock.server.url("/").toString(), "t1", "d", MARK))
        assertTrue(phoneContacts.turnOn())
        assertEquals(listOf(MARK), accounts.getAccountsByType(type).map { it.name })
        assertTrue(traces().isNotEmpty())
        forget.forget()
        assertEquals(0, accounts.getAccountsByType(type).size)
        assertEquals(emptyList<String>(), traces())
        assertFalse(phoneContacts.choice.value.on)
    }

    @Test
    fun `the sign-in code leaves the clipboard, another text stays`() = runBlocking {
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        clipboard.setPrimaryClip(secretClip("ABCD"))
        forget.forget()
        assertFalse(clipboard.hasPrimaryClip())
        clipboard.setPrimaryClip(android.content.ClipData.newPlainText("x", "mine"))
        forget.forget()
        assertTrue(clipboard.hasPrimaryClip())
    }

    private companion object {
        const val MARK = "Secret-de-Marie"
    }
}
