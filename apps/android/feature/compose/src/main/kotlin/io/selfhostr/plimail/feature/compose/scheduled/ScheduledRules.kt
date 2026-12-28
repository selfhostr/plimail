package io.selfhostr.plimail.feature.compose.scheduled

import androidx.annotation.StringRes
import io.selfhostr.plimail.api.models.ScheduledMessage
import io.selfhostr.plimail.api.models.ScheduledSendStatus
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.isSwitchedOff
import io.selfhostr.plimail.core.network.meansNoServer
import io.selfhostr.plimail.feature.compose.R
import java.time.Instant

/** What can be asked of a scheduled mail. */
enum class ScheduledAction(@StringRes val label: Int) {
    KeepTime(R.string.scheduled_keep_time),
    ChangeTime(R.string.scheduled_change_time),
    SendNow(R.string.scheduled_send_now),
    ToDraft(R.string.scheduled_to_draft),
    Cancel(R.string.scheduled_cancel),

    /** [Cancel] of one that is not waiting to leave: there is no send to cancel. */
    Remove(R.string.scheduled_remove),
    Restore(R.string.scheduled_restore),
}

internal fun instantOf(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }

/** The server refuses a time closer than a minute. */
internal fun isAhead(at: Instant?, now: Instant) = at != null && at.isAfter(now.plusSeconds(60))

/** What the server takes for [m] as it is now, the web's choices (`ScheduledScreen.tsx`) and the way back to the drafts. */
internal fun actionsOf(m: ScheduledMessage, now: Instant): List<ScheduledAction> = when (m.status) {
    ScheduledSendStatus.SCHEDULED ->
        if (m.sendingNow) listOf(ScheduledAction.Cancel)
        else listOf(ScheduledAction.ChangeTime, ScheduledAction.SendNow, ScheduledAction.ToDraft, ScheduledAction.Cancel)
    ScheduledSendStatus.PAUSED -> buildList {
        // The account is to be repaired first: at another time it would only be paused again.
        if (m.pauseReason != "needs_reauth" && m.pauseReason != "account_disabled") {
            if (isAhead(instantOf(m.sendAt), now)) add(ScheduledAction.KeepTime)
            add(ScheduledAction.ChangeTime)
        }
        add(ScheduledAction.SendNow)
        add(ScheduledAction.ToDraft)
        add(ScheduledAction.Cancel)
    }
    ScheduledSendStatus.FAILED -> listOf(ScheduledAction.ChangeTime, ScheduledAction.SendNow, ScheduledAction.ToDraft, ScheduledAction.Remove)
    ScheduledSendStatus.UNCERTAIN -> listOf(ScheduledAction.SendNow, ScheduledAction.ToDraft, ScheduledAction.Remove)
    ScheduledSendStatus.EDITING -> listOf(ScheduledAction.Cancel)
    ScheduledSendStatus.CANCELLED -> if (instantOf(m.restoreUntil)?.isAfter(now) == true) listOf(ScheduledAction.Restore) else emptyList()
    ScheduledSendStatus.SENDING, ScheduledSendStatus.SENT -> emptyList()
}

/** The list is about to change by itself: it is read again sooner. */
internal fun ScheduledMessage.moves(now: Instant): Boolean = when (status) {
    ScheduledSendStatus.SENDING -> true
    ScheduledSendStatus.SCHEDULED -> sendingNow || instantOf(dueAt)?.isBefore(now.plusSeconds(10)) == true
    else -> false
}

/** The server asks first: the mail may have gone already. */
internal fun Throwable.asksFirst() = this is ApiException && status == 409 && payload?.code?.startsWith("confirm_") == true

/** Why an action did not happen, in the app's words. */
@StringRes
internal fun refusal(e: Throwable): Int = when {
    e is ApiException && e.isSwitchedOff && e.payload?.code == "smtp_disabled" -> R.string.compose_error_smtp_disabled
    e.meansNoServer() -> R.string.compose_error_network
    e !is ApiException -> R.string.scheduled_error
    e.payload?.code == "sending_now" -> R.string.scheduled_error_leaving
    e.payload?.code == "held_elsewhere" -> R.string.scheduled_error_elsewhere
    e.payload?.code == "too_many" -> R.string.compose_error_schedule_many
    e.status == 400 -> R.string.scheduled_error_time
    e.status == 404 -> R.string.scheduled_error_gone
    e.status == 409 -> R.string.scheduled_error_state
    else -> R.string.scheduled_error
}

/** Why the server gave up on a mail (`failureCode`, specs/api/mail-send.md « The scheduled sender »); null: not known here. */
@StringRes
internal fun failureReason(code: String?): Int? = when (code) {
    "account_missing" -> R.string.scheduled_reason_account
    "alias_missing" -> R.string.scheduled_reason_alias
    "invalid_message" -> R.string.scheduled_reason_message
    "config" -> R.string.scheduled_reason_config
    "too_large" -> R.string.scheduled_reason_large
    "smtp_rejected" -> R.string.compose_send_reason_refused
    "tls" -> R.string.compose_send_reason_tls
    "smtp_auth_disabled" -> R.string.compose_send_reason_microsoft_off
    "gave_up", "connection_failed", "transient", "smtp_temporary" -> R.string.scheduled_reason_gave_up
    else -> null
}
