package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.models.*
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.serializer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.DynamicTest.dynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import org.junit.jupiter.api.assertThrows

private const val ID = "7d0c3f9e-1b2a-4c3d-8e9f-0a1b2c3d4e5f"
private const val USER = """{"id":"$ID","username":"lea","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false}"""
private const val DEVICE =
    """{"id":"$ID","name":"Pixel","platform":"android","createdAt":"2026-12-23T10:00:00.000Z","lastUsedAt":null,"lastIp":null,"current":true}"""
private const val ROW =
    """"id":"$ID","uid":"12","folder":"INBOX","message_id":null,"subject":"Bonjour","from_name":null,"from_email":"a@b.ch",
       "to_addresses":[],"cc_addresses":[],"reply_to":[],"in_reply_to":null,"thread_references":null,"date":"2026-12-23T10:00:00.000Z",
       "snippet":null,"is_read":false,"is_starred":false,"has_attachments":false,"account_id":"$ID","account_name":"A",
       "account_email":"l@b.ch","account_color":"#7da9ff","delivery_addresses":null,"category":null,"list_unsubscribe":null,
       "list_unsubscribe_post":null,"is_bulk":null,"reaction_emoji":null,"has_contact_photo":false"""
private const val THREAD =
    """$ROW,"thread_id":"t","reply_from_name":null,"reply_from_email":null,"reply_subject":null,"message_count":2,"unread_count":1,"others_starred":false"""

/** One real answer per branch of the unions of the contract, read as the app reads them. */
class UnionTest {
    /** The branches [json] is read as, from the outside in: the name of each wrapper. */
    private fun <T : Any> read(type: KSerializer<T>, json: String): String {
        var at: Any = PlimailHttp.json.decodeFromString(type, json)
        val names = mutableListOf<String>()
        while (at.javaClass.interfaces.any { it.isAnnotationPresent(Metadata::class.java) } && at.javaClass.simpleName.run { endsWith("Value") || endsWith("Wrapper") }) {
            names += at.javaClass.simpleName
            at = at.javaClass.getMethod("unbox-impl").invoke(at)!!
        }
        return names.joinToString("/")
    }

    private inline fun <reified T : Any> case(json: String, expected: String): DynamicTest =
        dynamicTest("${T::class.simpleName} $expected ${json.take(90)}") { assertEquals(expected, read(serializer<T>(), json)) }

    @TestFactory
    fun `each branch is read as itself`() = listOf(
        case<AccountsReconnect200Response>("""{"ok":true}""", "OkBodyValue"),
        case<AccountsReconnect200Response>("""{"ok":true,"connection":"connected"}""", "ReconnectReportValue/ConnectedWrapper"),
        case<AccountsReconnect200Response>("""{"ok":true,"connection":"connecting"}""", "ReconnectReportValue/ConnectingWrapper"),
        case<AccountsReconnect200Response>(
            """{"ok":true,"connection":"failed","code":"connection","error":"x"}""", "ReconnectReportValue/FailedWrapper",
        ),
        case<MailSpamMoveResult>("""{"ok":true,"folder":"Junk","newUid":12}""", "MailSpamMoveResultAnyOfValue"),
        case<MailSpamMoveResult>("""{"ok":true,"folder":"Junk","newUid":null}""", "MailSpamMoveResultAnyOfValue"),
        case<MailSpamMoveResult>("""{"ok":true,"alreadyInFolder":true,"folder":"Junk"}""", "MailSpamMoveResultAnyOf1Value"),
        case<MailUnsubscribeResult>("""{"ok":true,"type":"url","url":"https://a.ch/u","mailto":null}""", "MailUnsubscribeResultAnyOfValue"),
        case<MailUnsubscribeResult>("""{"ok":true,"type":"mailto","url":null,"mailto":"u@a.ch"}""", "MailUnsubscribeResultAnyOfValue"),
        case<MailUnsubscribeResult>("""{"ok":true,"type":"one-click"}""", "MailUnsubscribeResultAnyOf1Value"),
        case<SendOutcome>(
            """{"ok":true,"pending":true,"pendingId":"$ID","sendAt":"2026-12-23T10:00:00.000Z","remainingMs":10000}""", "HeldSendResultValue",
        ),
        case<SendOutcome>("""{"ok":true}""", "SendResultValue"),
        case<SendOutcome>("""{"ok":true,"sentFolder":"Sent","messageId":"<a@b>"}""", "SendResultValue"),
        case<SendOutcome>("""{"ok":true,"sentCopySaved":false,"rejected":["a@b.ch"]}""", "SendResultValue"),
        case<CancelSendResult>("""{"cancelled":true}""", "SendCancelledValue"),
        case<CancelSendResult>("""{"cancelled":false,"status":"sent","result":{"ok":true}}""", "SendNotCancelledValue"),
        case<CancelSendResult>("""{"cancelled":false,"status":"failed","error":"x","code":"y"}""", "SendNotCancelledValue"),
        case<ConnectionProbe>("""{"ok":true}""", "ConnectionProbeOkValue"),
        case<ConnectionProbe>("""{"ok":false,"code":"auth_failed","error":"x"}""", "ConnectionProbeFailedValue"),
        case<TestAccountResult>("""{"ok":true,"protocol":"jmap","jmap":{"ok":true},"session_url":null}""", "JmapTestResultValue"),
        case<TestAccountResult>("""{"ok":true,"imap":{"ok":true},"smtp":null}""", "ImapTestResultValue"),
        case<DeviceLoginResponse>("""{"token":"plmd_x","device":$DEVICE,"user":$USER}""", "DeviceSignedInBodyValue"),
        case<DeviceLoginResponse>("""{"ok":true,"emailHint":"l***@b.ch"}""", "DeviceLoginCodeResentValue"),
        case<DeviceLoginResponse>(
            """{"requiresEmailOTP":true,"emailHint":"l***@b.ch","challenge":"c","expiresIn":600}""", "DeviceLoginChallengeValue/DeviceLoginEmailCodeValue",
        ),
        case<DeviceLoginResponse>("""{"requiresTOTP":true,"challenge":"c","expiresIn":300}""", "DeviceLoginChallengeValue/DeviceLoginTotpValue"),
        case<DeviceLoginResponse>(
            """{"requiresMFAEnrollment":true,"enrollmentToken":"e","expiresIn":600}""", "DeviceLoginChallengeValue/DeviceLoginEnrolValue",
        ),
        case<DeviceLoginResponse>("""{"requiresMFAEnrollment":true}""", "DeviceLoginChallengeValue/DeviceLoginEnrolValue"),
        case<AuthQrPairExchange200Response>(
            """{"status":"claimed","expiresAt":"2026-12-23T10:00:00.000Z"}""", "AuthQrPairExchange200ResponseAnyOfValue",
        ),
        case<AuthQrPairExchange200Response>("""{"status":"completed","token":"plmd_x","device":$DEVICE,"user":$USER}""", "QrPairCompletedValue"),
        case<AuthQrLoginPoll200Response>(
            """{"status":"scanned","expiresAt":"2026-12-23T10:00:00.000Z"}""", "AuthQrLoginPoll200ResponseAnyOfValue",
        ),
        case<AuthQrLoginPoll200Response>("""{"status":"approved","user":$USER}""", "AuthQrLoginPoll200ResponseAnyOf1Value"),
        case<AuthUnlock401Response>("""{"error":"Too many attempts","signedOut":true}""", "AuthUnlock401ResponseAnyOfValue"),
        case<AuthUnlock401Response>("""{"error":"Invalid PIN","attemptsLeft":2}""", "AuthUnlock401ResponseAnyOf1Value"),
        case<AuthUnlock401Response>("""{"error":"Invalid PIN"}""", "AuthUnlock401ResponseAnyOf1Value"),
        case<MessageListResponse>("""{"messages":[{$THREAD}],"total":1,"threaded":true,"nextCursor":null}""", "ThreadedMessageListValue"),
        case<MessageListResponse>("""{"messages":[],"total":0,"threaded":true}""", "ThreadedMessageListValue"),
        case<MessageListResponse>("""{"messages":[{$ROW}],"total":1}""", "FlatMessageListValue"),
        case<MailSendUpdateScheduled200Response>(
            """{"status":"scheduled","sendAt":"s","undoToken":"t","undoUntil":"u","id":"$ID","version":2}""", "MailSendUpdateScheduled200ResponseAnyOfValue",
        ),
        case<MailSendUpdateScheduled200Response>(
            """{"id":"$ID","sendAt":"s","status":"scheduled","version":2}""", "MailSendUpdateScheduled200ResponseAnyOf1Value",
        ),
        case<AuthChangePassword400Response>("""{"error":"x","code":"y"}""", "CodedErrorBodyValue"),
        case<AuthChangePassword400Response>("""{"error":"x"}""", "ErrorBodyValue"),
        case<ReplyDraftIndicator>("""{"exists":true,"accountId":"a"}""", "ReplyDraftIndicatorAnyOfValue"),
        case<ReplyDraftIndicator>("""{"unknown":true}""", "ReplyDraftIndicatorAnyOf1Value"),
        case<DeviceSignInStatus>("""{"status":"pending","retryAfter":5}""", "PendingWrapper"),
        case<DeviceSignInStatus>("""{"status":"done","accountId":"a","email":"l@b.ch","created":true}""", "DoneWrapper"),
        case<DeviceSignInStatus>("""{"status":"failed","error":"expired"}""", "FailedWrapper"),
        case<Reminder>("""{"kind":"relative","minutes":15}""", "RelativeWrapper"),
        case<Reminder>("""{"kind":"absolute","at":"2026-12-23T10:00:00Z"}""", "AbsoluteWrapper"),
        // No object: by the kind of JSON.
        case<PortInput>("993", "IntValue"),
        case<PortInput>("\"993\"", "StringValue"),
        case<MailSendGetReplyDraft200ResponseDraftUidValidity>("1700000000", "BigDecimalValue"),
        case<MailSendGetReplyDraft200ResponseDraftUidValidity>("\"1700000000\"", "StringValue"),
        case<SaveDraftBodyTo>("""["a@b.ch"]""", "ListStringValue"),
        case<SaveDraftBodyTo>("\"a@b.ch\"", "StringValue"),
    )

    @TestFactory
    fun `a server that leaves out or adds a field is still read`() = listOf(
        case<MailSpamMoveResult>("""{"ok":true,"folder":"Junk"}""", "MailSpamMoveResultAnyOfValue"),
        case<MailUnsubscribeResult>("""{"ok":true,"type":"url","url":"https://a.ch/u"}""", "MailUnsubscribeResultAnyOfValue"),
        case<TestAccountResult>("""{"ok":true,"imap":{"ok":true}}""", "ImapTestResultValue"),
        case<DeviceLoginResponse>("""{"token":"plmd_x","device":$DEVICE,"user":$USER,"newField":{"a":1}}""", "DeviceSignedInBodyValue"),
        case<SendOutcome>("""{"ok":true,"newField":1}""", "SendResultValue"),
        // A connection test that failed never reads as one that went well.
        case<ConnectionProbe>("""{"ok":false,"code":"a_new_one","error":"x"}""", "ConnectionProbeFailedValue"),
        case<ConnectionProbe>("""{"ok":false,"error":"x"}""", "ConnectionProbeFailedValue"),
    )

    @Test
    fun `an answer that contradicts every branch is no answer, and is not quoted`() {
        val e = assertThrows<SerializationException> { PlimailHttp.json.decodeFromString<ConnectionProbe>("""{"ok":false,"token":"plmd_secret"}""") }
        assertFalse(e.message!!.contains("plmd_secret"))
        val gone = assertThrows<SerializationException> { PlimailHttp.json.decodeFromString<DeviceLoginResponse>("""{"token":"plmd_secret","user":1}""") }
        assertFalse(gone.stackTraceToString().contains("plmd_secret"))
    }

    @Test
    fun `a union is written as its branch`() {
        assertEquals("993", PlimailHttp.requestJson.encodeToString(PortInputSerializer, PortInput.IntValue(993)))
        assertEquals("\"993\"", PlimailHttp.requestJson.encodeToString(PortInputSerializer, PortInput.StringValue("993")))
        val uid = MailSendGetReplyDraft200ResponseDraftUidValidity.BigDecimalValue(java.math.BigDecimal("17000000000"))
        assertEquals("17000000000", PlimailHttp.requestJson.encodeToString(MailSendGetReplyDraft200ResponseDraftUidValiditySerializer, uid))
        assertTrue(PlimailHttp.requestJson.encodeToString(SaveDraftBodyToSerializer, SaveDraftBodyTo.ListStringValue(listOf("a"))) == """["a"]""")
    }
}
