package io.selfhostr.plimail.feature.compose.scheduled

import io.selfhostr.plimail.api.models.ScheduledDetailResult
import io.selfhostr.plimail.api.models.ScheduledDetailSummary
import io.selfhostr.plimail.api.models.ScheduledMessage
import io.selfhostr.plimail.api.models.ScheduledSendStatus
import java.math.BigDecimal

internal const val ID = "77777777-7777-4777-8777-777777777777"

internal fun scheduled(
    status: ScheduledSendStatus,
    id: String = ID,
    sendAt: String = "2026-12-28T07:00:00Z",
    subject: String = "Rapport de décembre",
    to: List<String> = listOf("camille@exemple.ch"),
    sendingNow: Boolean = false,
    attempts: Int = 0,
    pauseReason: String? = null,
    failureCode: String? = null,
    failureDetail: String? = null,
    restoreUntil: String? = null,
    sentAt: String? = null,
    rejected: List<String> = emptyList(),
) = ScheduledMessage(
    id = id, accountId = "a1", status = status, sendAt = sendAt, dueAt = sendAt, timeZone = null, version = BigDecimal.ONE, attempts = BigDecimal(attempts),
    restoreUntil = restoreUntil, sendingNow = sendingNow, sentAt = sentAt, sentLate = null, pauseReason = pauseReason, failureCode = failureCode, failureDetail = failureDetail,
    summary = if (status == ScheduledSendStatus.SENT) null else ScheduledDetailSummary(subject, to, BigDecimal.ZERO, BigDecimal.ZERO, "Bonjour", BigDecimal.ZERO),
    result = if (status == ScheduledSendStatus.SENT) ScheduledDetailResult(sentFolder = "Sent", messageId = "<m@x>", sentCopySaved = true, rejected = rejected, deferred = emptyList()) else null,
)
