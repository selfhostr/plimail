package io.selfhostr.plimail.feature.rooms

import androidx.annotation.StringRes

@get:StringRes
internal val CallProblem.message: Int
    get() = when (this) {
        CallProblem.Full -> R.string.rooms_problem_full
        CallProblem.Forbidden -> R.string.rooms_problem_forbidden
        CallProblem.Gone -> R.string.rooms_problem_gone
        CallProblem.Unreachable -> R.string.rooms_problem_unreachable
        CallProblem.Unavailable -> R.string.rooms_problem_unavailable
        CallProblem.Removed -> R.string.rooms_problem_removed
        CallProblem.Deleted -> R.string.rooms_problem_deleted
        CallProblem.OtherDevice -> R.string.rooms_problem_other_device
        CallProblem.Lost -> R.string.rooms_problem_lost
        CallProblem.Busy -> R.string.rooms_problem_busy
        CallProblem.Failed -> R.string.rooms_problem_failed
    }

/** A join that failed for a reason that may pass: the screen offers to try again. */
internal val CallProblem.canRetry: Boolean
    get() = when (this) {
        CallProblem.Full, CallProblem.Unreachable, CallProblem.Lost, CallProblem.Busy, CallProblem.Failed, CallProblem.OtherDevice -> true
        else -> false
    }

@get:StringRes
internal val CallNotice.message: Int
    get() = when (this) {
        CallNotice.MicDenied -> R.string.rooms_notice_mic_denied
        CallNotice.NoMic -> R.string.rooms_notice_no_mic
        CallNotice.MicFailed -> R.string.rooms_notice_mic_failed
        CallNotice.ShareDenied -> R.string.rooms_notice_share_denied
        CallNotice.ShareFailed -> R.string.rooms_notice_share_failed
        CallNotice.NotificationsOff -> R.string.rooms_notice_notifications
        CallNotice.ActionFailed -> R.string.rooms_notice_action_failed
        CallNotice.NoiseFailed -> R.string.rooms_notice_noise_failed
        CallNotice.CameraDenied -> R.string.rooms_notice_camera_denied
        CallNotice.NoCamera -> R.string.rooms_notice_no_camera
        CallNotice.CameraFailed -> R.string.rooms_notice_camera_failed
        CallNotice.CameraUnsupported -> R.string.rooms_notice_camera_unsupported
        CallNotice.ShareStopped -> R.string.rooms_notice_share_stopped
        CallNotice.StuckMic -> R.string.rooms_notice_stuck_mic
        CallNotice.StuckCamera -> R.string.rooms_notice_stuck_camera
    }

@get:StringRes
internal val CallPhase.label: Int
    get() = when (this) {
        CallPhase.Joining, CallPhase.Idle -> R.string.rooms_state_joining
        CallPhase.Connected -> R.string.rooms_state_connected
        CallPhase.Reconnecting -> R.string.rooms_state_reconnecting
        CallPhase.Failed -> R.string.rooms_state_failed
    }

@get:StringRes
internal val RouteKind.label: Int
    get() = when (this) {
        RouteKind.Earpiece -> R.string.rooms_output_earpiece
        RouteKind.Speaker -> R.string.rooms_output_speaker
        RouteKind.Bluetooth -> R.string.rooms_output_bluetooth
        RouteKind.Wired -> R.string.rooms_output_wired
    }
