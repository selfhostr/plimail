package io.selfhostr.plimail.feature.maillist.offline

import android.app.Application
import androidx.work.Configuration
import androidx.work.NetworkType
import androidx.work.WorkManager
import io.selfhostr.plimail.api.models.AttachmentInfo
import io.selfhostr.plimail.api.models.MessageBody
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.withKept
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class OfflineWorkTest {
    private val context = RuntimeEnvironment.getApplication()

    @Test
    fun `ten pushes are one work, and the periodic one waits for a charged battery`() {
        WorkManager.initialize(context, Configuration.Builder().setExecutor { }.setTaskExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        val manager = WorkManager.getInstance(context)
        repeat(10) { OfflineWork.now(context) }
        repeat(2) { OfflineWork.schedule(context) }
        val now = manager.getWorkInfosForUniqueWork("offline-mail-now").get().single()
        assertEquals(NetworkType.CONNECTED, now.constraints.requiredNetworkType)
        // What the app did not finish does not hold back the mail of a push.
        OfflineWork.rest(context)
        assertTrue(manager.getWorkInfosForUniqueWork("offline-mail-rest").get().single().constraints.requiresBatteryNotLow())
        val periodic = manager.getWorkInfosForUniqueWork("offline-mail").get().single()
        assertTrue(periodic.constraints.requiresBatteryNotLow())
        assertEquals(3_600_000L, periodic.periodicityInfo!!.repeatIntervalMillis)
    }

    @Test
    fun `the search text is the body's words, never cipher text`() {
        val body = """{"html":"<style>p{}</style><p>Porte&nbsp;<b>B32</b> &amp; si&#232;ge</p>","attachments":[],"lightOnly":false,"inlineImagesFitted":false,
          "hasBlockedRemoteImages":false,"remoteImagesBlocked":true,"remoteImagesProxied":false,"trackersBlocked":0,"bccAddresses":[]}"""
        val parsed = PlimailHttp.json.decodeFromString(MessageBody.serializer(), body)
        assertEquals("Porte B32 & siège", parsed.searchText().replace(Regex("\\s+"), " ").trim())
        assertEquals("", parsed.copy(pgp = MessageBody.Pgp.ENCRYPTED, text = "-----BEGIN PGP MESSAGE-----").searchText())
        assertEquals("Porte B32 & siège Ouvrez ceci", parsed.copy(text = "Ouvrez\n  ceci").searchText())
        // The size of a file in base64 is the one of the text that carries it.
        assertEquals(300L, parsed.copy(attachments = listOf(AttachmentInfo("2", "a", "b", 400.toBigDecimal()))).parts().single().size)
    }

    @Test
    fun `kept mail goes to its place in the list, but not among conversations`() {
        fun row(n: Int) = MailRow(id = "m$n", folder = "INBOX", accountId = "a", date = "2026-12-%02dT08:00:00.000Z".format(n))
        val rows = listOf(row(20), row(10))
        val kept = listOf(row(24), row(20), row(15), row(5))
        fun ids(grouped: Boolean, older: Boolean) = withKept(rows, kept, grouped, older).map { it.id }
        assertEquals(listOf("m24", "m20", "m15", "m10", "m5"), ids(grouped = false, older = true))
        assertEquals(listOf("m24", "m20", "m10", "m5"), ids(grouped = true, older = true))
        assertEquals(listOf("m24", "m20", "m15", "m10"), ids(grouped = false, older = false))
        assertEquals(kept, withKept(emptyList(), kept, grouped = true, older = false))
    }
}
