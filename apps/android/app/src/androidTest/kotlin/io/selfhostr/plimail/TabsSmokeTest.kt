package io.selfhostr.plimail

import android.os.ParcelFileDescriptor
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isSelected
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * On the emulator, against a local mock server: sign in, then every tab and the contacts open and keep the bottom
 * bar, « Nouveau message » opens the composer, and the settings sign out (retours 95, 96, 97). Each step leaves a screenshot in
 * /data/local/tmp/plimail-shots for the CI artifact.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class TabsSmokeTest {
    @get:Rule
    val compose = mainActivityRule()

    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val body = answers["${request.method} $path"]
                    ?: return MockResponse().setResponseCode(404).setHeader("Content-Type", "application/json").setBody("""{"error":"Not found"}""")
                return MockResponse().setResponseCode(200).setHeader("Content-Type", "application/json").setBody(body)
            }
        }
        start()
    }

    @After
    fun stop() = server.shutdown()

    private fun shot(name: String) {
        compose.waitForIdle()
        shell("mkdir -p /data/local/tmp/plimail-shots")
        shell("screencap -p /data/local/tmp/plimail-shots/$name.png")
    }

    /** Runs [command] as the shell user, to its end. */
    private fun shell(command: String) {
        val out = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command)
        ParcelFileDescriptor.AutoCloseInputStream(out).use { it.readBytes() }
    }

    private fun waitForText(text: String, timeoutMs: Long = 10_000) =
        compose.waitUntil(timeoutMs) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    private fun waitForTag(tag: String, timeoutMs: Long = 10_000) =
        compose.waitUntil(timeoutMs) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }

    /** The bottom bar is there with its three tabs. */
    private fun assertTabBar() = TABS.forEach { compose.onNodeWithTag(it).assertIsDisplayed() }

    /** Opens [tab] from the bar: it is the chosen one, and the bar stays. */
    private fun open(tab: String) {
        compose.onNodeWithTag(tab).performClick()
        // The screen that leaves keeps its own bar while it fades out: one bar, with this tab chosen.
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag(tab).fetchSemanticsNodes().size == 1 &&
                compose.onAllNodes(hasTestTag(tab) and isSelected()).fetchSemanticsNodes().size == 1
        }
        assertTabBar()
    }

    @Test
    fun signInThenEveryTabAndCompose() = try {
        everyTab()
    } catch (e: Throwable) {
        // What was on screen: the emulator of the CI is the only place this runs.
        shot("failure")
        throw e
    }

    private fun everyTab() {
        // The sign-in: credentials, then server, identifier and password in one form.
        waitForText("Se connecter avec mes identifiants")
        compose.onNodeWithText("Se connecter avec mes identifiants").performClick()
        waitForText("Nom d'utilisateur")
        compose.onAllNodes(hasSetTextAction())[0].performTextReplacement(server.url("/").toString())
        compose.onAllNodes(hasSetTextAction())[1].performTextInput("alice")
        compose.onAllNodes(hasSetTextAction())[2].performTextInput("secret")
        // The keyboard's own button: it covers « Se connecter » on this screen, and a click there lands on the keys.
        compose.onAllNodes(hasSetTextAction())[2].performImeAction()

        // The first account's inbox: « Toutes les boîtes » is only the title until the accounts are known.
        waitForText("Réunion de jeudi", timeoutMs = 30_000)
        assertTabBar()
        shot("1-inbox")

        // 95: the agenda opens.
        open("tab-agenda")
        compose.onNodeWithContentDescription("Agendas").assertIsDisplayed()
        shot("2-agenda")

        open("tab-chat")
        shot("3-chat")

        // 96: the contacts, behind the icon of the mail's capsule, keep the bottom bar.
        open("tab-mail")
        compose.onNodeWithTag("contactsButton").performClick()
        // The round « + »: its words are only for the screen reader.
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Nouveau contact").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("contactsButton").fetchSemanticsNodes().isEmpty() }
        assertTabBar()
        shot("4-contacts")

        // 97: back to the mail, « Nouveau message » opens the composer, which closes without a question when empty.
        open("tab-mail")
        compose.onNodeWithContentDescription("Nouveau message").performClick()
        waitForTag("closeEditorButton")
        compose.onNodeWithTag("closeEditorButton").assertIsDisplayed()
        shot("5-compose")
        compose.onNodeWithTag("closeEditorButton").performClick()
        waitForTag("profileButton")

        // The settings, behind the user's button. Signed out there, so the other tests start on the sign-in.
        compose.onNodeWithTag("profileButton").performClick()
        waitForText("Réglages")
        compose.onNodeWithText("Réglages").performClick()
        waitForTag("signOutButton")
        shot("6-settings")
        compose.onNodeWithTag("signOutButton").performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Se déconnecter").fetchSemanticsNodes().size > 1 }
        compose.onAllNodesWithText("Se déconnecter").onLast().performClick()
        waitForText("Se connecter avec mes identifiants")
    }

    private companion object {
        val TABS = listOf("tab-mail", "tab-agenda", "tab-chat")
        const val ACCOUNT = "aaaaaaaa-0000-4000-8000-000000000001"
        const val MESSAGE = "11111111-0000-4000-8000-000000000001"

        val account = """{"id":"$ACCOUNT","name":"Noé","email_address":"noe@exemple.ch","color":"#7da9ff","protocol":"imap",
          "imap_skip_tls_verify":false,"oauth_public_client":false,"include_in_unified_inbox":true,"notifications_muted":false,
          "notificationFolders":[],"folder_mappings":{},"signature_enabled":false,"categorization_enabled":false,
          "auto_cc_addresses":[],"auto_bcc_addresses":[],"aliases":[],"enabled":true,"sync_error":null}"""

        val row = """{"id":"$MESSAGE","uid":"1","folder":"INBOX","message_id":"<m1@x>","subject":"Réunion de jeudi",
          "from_name":"Camille Rochat","from_email":"c@exemple.ch","to_addresses":[],"cc_addresses":null,"reply_to":null,
          "in_reply_to":null,"thread_references":null,"date":"2026-12-03T09:42:00.000Z",
          "snippet":"Bonjour, je vous propose de décaler à 14 h.","is_read":false,"is_starred":false,"has_attachments":false,
          "account_id":"$ACCOUNT","account_name":"Noé","account_email":"noe@exemple.ch","account_color":"#7da9ff",
          "delivery_addresses":null,"thread_id":"t-1","reply_from_name":null,"reply_from_email":null,"reply_subject":null,
          "category":null,"list_unsubscribe":null,"list_unsubscribe_post":null,"is_bulk":null,"reaction_emoji":null,
          "has_contact_photo":false,"message_count":1,"unread_count":1,"others_starred":false}"""

        val answers = mapOf(
            "POST /api/auth/device-login" to """{"token":"plmd_abc","device":{"id":"6f1c2b9e-1d2a-4c55-9a43-1b9f6f0d2c11",
              "name":"Pixel","platform":"android","createdAt":"2026-12-03T10:00:00.000Z","lastUsedAt":null,"lastIp":null,
              "current":true},"user":{"id":"0b8f4a3e-6a59-4d9f-8f8e-2d7c1c0e9a10","username":"alice","isAdmin":false,
              "totpEnabled":false,"displayName":null,"avatar":null}}""",
            "GET /api/accounts" to "[$account]",
            "GET /api/mail/messages" to """{"messages":[$row],"total":1,"threaded":true,"nextCursor":null}""",
        )
    }
}
