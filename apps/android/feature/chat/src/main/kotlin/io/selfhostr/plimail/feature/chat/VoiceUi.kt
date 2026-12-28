package io.selfhostr.plimail.feature.chat

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.border
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Symbols
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** What the voice players read: the one note that plays, where it is, the speed. The thread's view model provides it. */
internal val LocalVoicePlayback = staticCompositionLocalOf<StateFlow<PlaybackState>> { MutableStateFlow(PlaybackState()) }

/** What a voice note asks of its owner. */
internal interface VoiceActions {
    fun toggleVoice(attachment: ChatAttachment) {}
    fun seekVoice(attachment: ChatAttachment, fraction: Float) {}
    fun cycleVoiceSpeed() {}
    fun summarize(messageId: String, attachmentId: String) {}
}

private val MAX_VOICE_WIDTH = 280.dp

/**
 * A voice note in a bubble: play and pause, the waveform as a position slider, the length (or where it is), the
 * speed, and under it the transcription folded to three lines and, for a long one, « Résumer ». The transcription is
 * also what a screen reader gets of the audio.
 */
@Composable
internal fun VoiceNote(
    messageId: String,
    attachment: ChatAttachment,
    voice: ChatVoice,
    author: String,
    ink: Color,
    summary: SummaryProgress?,
    actions: VoiceActions,
) {
    val playback by LocalVoicePlayback.current.collectAsState()
    val phase = playback.phaseOf(attachment.id)
    val position = playback.positionOf(attachment.id)
    val playing = phase == PlayPhase.Playing
    val total = voice.durationMs
    val progress = if (total > 0) (position.toFloat() / total).coerceIn(0f, 1f) else 0f
    Column(Modifier.widthIn(min = 250.dp, max = MAX_VOICE_WIDTH).padding(horizontal = 10.dp, vertical = 8.dp).testTag("voice-${attachment.id}")) {
        val description = stringResource(R.string.voice_from, author, voiceClock(total))
        if (attachment.missing) {
            // Nothing to play; what was said may be left, if it was written down before.
            Text(description, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium), color = ink)
            Text(stringResource(R.string.chat_file_missing), style = TextStyle(fontSize = 12.sp), color = ink.copy(alpha = 0.75f))
            val said = voice.transcript.view()
            if (said is TranscriptView.Text) TranscriptBlock(messageId, attachment.id, said, voice.transcript?.language, ink, summary, actions)
            return@Column
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            PlayButton(playing = playing, loading = phase == PlayPhase.Loading, tint = ink, tag = "voicePlay-${attachment.id}", context = description) { actions.toggleVoice(attachment) }
            Column(Modifier.weight(1f)) {
                Waveform(
                    bars = voice.waveform,
                    progress = progress,
                    ink = ink,
                    valueText = stringResource(R.string.voice_position_value, voiceClock(position), voiceClock(total)),
                    tag = "voiceWave-${attachment.id}",
                    onSeek = { actions.seekVoice(attachment, it) },
                )
                Text(
                    voiceClock(if (playing || position > 0) position else total),
                    style = TextStyle(fontSize = 12.sp),
                    color = ink.copy(alpha = 0.75f),
                    modifier = Modifier.testTag("voiceTime-${attachment.id}"),
                )
            }
            SpeedChip(playback.speed, ink, actions::cycleVoiceSpeed)
        }
        if (phase == PlayPhase.Failed) {
            Text(stringResource(R.string.voice_load_failed), style = TextStyle(fontSize = 12.sp), color = ink.copy(alpha = 0.8f), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
        TranscriptBlock(messageId, attachment.id, voice.transcript.view(), voice.transcript?.language, ink, summary, actions)
    }
}

@Composable
internal fun PlayButton(playing: Boolean, loading: Boolean, tint: Color, tag: String, context: String? = null, onClick: () -> Unit) {
    val action = stringResource(if (playing) R.string.voice_pause else R.string.voice_play)
    val label = if (context != null) "$action, $context" else action
    Box(
        Modifier.size(Size.touch).clip(CircleShape).background(tint.copy(alpha = 0.14f)).clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label }.testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        if (loading) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = tint)
        } else {
            Icon(if (playing) VoiceIcons.Pause else VoiceIcons.Play, contentDescription = null, tint = tint, modifier = Modifier.size(26.dp))
        }
    }
}

@Composable
private fun SpeedChip(speed: Float, ink: Color, onClick: () -> Unit) {
    val label = speedLabel(speed)
    val description = stringResource(R.string.voice_speed, label)
    Box(
        Modifier.size(Size.touch).clip(CircleShape).clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description }.testTag("voiceSpeed"),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.clip(RoundedCornerShape(10.dp)).background(ink.copy(alpha = 0.14f)).padding(horizontal = 7.dp, vertical = 4.dp)) {
            Text(label, style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.SemiBold), color = ink)
        }
    }
}

/**
 * The bars of a note; the played part in full ink. It is the position slider: a tap or a drag seeks, and a screen
 * reader's « adjust » does too ([onSeek] gets a fraction 0..1).
 */
@Composable
internal fun Waveform(bars: List<Int>, progress: Float, ink: Color, valueText: String, tag: String, onSeek: (Float) -> Unit) {
    val shown = bars.ifEmpty { List(32) { 20 } }
    val label = stringResource(R.string.voice_position)
    // The position moves ten times a second: the gesture handlers keep the latest callback without restarting.
    val seek by rememberUpdatedState(onSeek)
    Canvas(
        Modifier.fillMaxWidth().height(Size.touch)
            .pointerInput(Unit) { detectTapGestures { seek((it.x / size.width).coerceIn(0f, 1f)) } }
            .pointerInput(Unit) { detectHorizontalDragGestures { change, _ -> seek((change.position.x / size.width).coerceIn(0f, 1f)) } }
            .semantics {
                contentDescription = label
                stateDescription = valueText
                progressBarRangeInfo = ProgressBarRangeInfo(progress, 0f..1f)
                setProgress { value -> seek(value.coerceIn(0f, 1f)); true }
            }
            .testTag(tag),
    ) {
        val slot = size.width / shown.size
        val stroke = (slot * 0.62f).coerceAtLeast(2f)
        shown.forEachIndexed { i, level ->
            val x = slot * (i + 0.5f)
            val half = (size.height * 0.75f * level.coerceIn(8, 100) / 100f) / 2f
            val played = (i + 0.5f) / shown.size <= progress
            drawLine(
                color = if (played) ink else ink.copy(alpha = 0.35f),
                start = Offset(x, size.height / 2 - half),
                end = Offset(x, size.height / 2 + half),
                strokeWidth = stroke,
                cap = StrokeCap.Round,
            )
        }
    }
}

/** The transcription under a note: folded to [TranscriptView.FOLD_LINES] lines, « Résumer » from 40 words, the summary once there is one. */
@Composable
internal fun TranscriptBlock(
    messageId: String,
    attachmentId: String,
    view: TranscriptView,
    language: String?,
    ink: Color,
    summary: SummaryProgress?,
    actions: VoiceActions,
) {
    val small = TextStyle(fontSize = 13.sp, lineHeight = 18.sp)
    val quiet = ink.copy(alpha = 0.75f)
    when (view) {
        TranscriptView.Hidden -> Unit
        TranscriptView.Pending -> Text(
            stringResource(R.string.voice_transcribing),
            style = small.copy(fontStyle = FontStyle.Italic),
            color = quiet,
            modifier = Modifier.padding(top = 4.dp).testTag("transcript-pending-$attachmentId"),
        )
        is TranscriptView.Missing -> Text(
            stringResource(if (view.failed) R.string.voice_failed else R.string.voice_none),
            style = small,
            color = quiet,
            modifier = Modifier.padding(top = 4.dp).testTag("transcript-missing-$attachmentId"),
        )
        TranscriptView.Silent -> Text(stringResource(R.string.voice_silent), style = small, color = quiet, modifier = Modifier.padding(top = 4.dp))
        is TranscriptView.Text -> Column(Modifier.padding(top = 4.dp)) {
            var open by rememberSaveable(attachmentId) { mutableStateOf(false) }
            var overflows by remember(view.text) { mutableStateOf(false) }
            Text(
                view.text,
                style = small.copy(fontSize = 14.sp, lineHeight = 19.sp),
                color = ink,
                maxLines = if (open) Int.MAX_VALUE else TranscriptView.FOLD_LINES,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = { if (!open) overflows = it.hasVisualOverflow },
                modifier = Modifier.testTag("transcript-$attachmentId"),
            )
            if (overflows || open) {
                val label = stringResource(if (open) R.string.voice_show_less else R.string.voice_show_all)
                Box(
                    Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button) { open = !open }
                        .padding(end = 12.dp).testTag("transcriptToggle-$attachmentId"),
                    contentAlignment = Alignment.CenterStart,
                ) { Text(label, style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold), color = ink) }
            }
            if (view.summary != null) {
                Column(Modifier.padding(top = 6.dp).fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(ink.copy(alpha = 0.10f)).padding(10.dp).testTag("summary-$attachmentId")) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Icon(VoiceIcons.Sparkle, contentDescription = null, tint = ink, modifier = Modifier.size(14.dp))
                        Text(stringResource(R.string.voice_summary), style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.SemiBold), color = ink, modifier = Modifier.semantics { heading() })
                    }
                    Text(view.summary, style = TextStyle(fontSize = 14.sp, lineHeight = 19.sp), color = ink)
                }
            } else if (view.canSummarize) {
                val loading = summary?.loading == true
                Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(12.dp)).border(1.dp, ink.copy(alpha = 0.4f), RoundedCornerShape(12.dp))
                            .clickable(enabled = !loading, role = Role.Button) { actions.summarize(messageId, attachmentId) }
                            .padding(horizontal = 12.dp).testTag("summarize-$attachmentId"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (loading) {
                            CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = ink)
                        } else {
                            Icon(VoiceIcons.Sparkle, contentDescription = null, tint = ink, modifier = Modifier.size(14.dp))
                        }
                        Text(stringResource(if (loading) R.string.voice_summarizing else R.string.voice_summarize), style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold), color = ink)
                    }
                }
                summary?.error?.let {
                    Text(
                        stringResource(it.message),
                        style = TextStyle(fontSize = 12.sp),
                        color = quiet,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("summaryError-$attachmentId"),
                    )
                }
            }
        }
    }
}

// --- The composer's side: the microphone button, the recording bar, the take to listen to ---

/** What the recorder asks of its owner. */
internal interface RecorderActions {
    fun startRecording() {}
    fun stopRecording() {}
    fun cancelRecording() {}
    fun recordingPermissionRefused(blocked: Boolean) {}
    fun dismissRecorderProblem() {}
    fun sendVoice() {}
    fun toggleDraftVoice() {}
    fun seekDraftVoice(fraction: Float) {}
}

private tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

/** The microphone button: RECORD_AUDIO is asked at the first tap; a refusal is told to the recorder, and the way to settings is offered when it will not be asked again. */
@Composable
internal fun MicButton(actions: RecorderActions, enabled: Boolean = true) {
    val colors = PlimailTheme.colors
    val context = LocalContext.current
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            actions.startRecording()
        } else {
            val activity = context.activity()
            // Asking again is possible only when the system still shows its rationale after this refusal.
            val canAskAgain = activity?.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO) == true
            actions.recordingPermissionRefused(blocked = !canAskAgain)
        }
    }
    val label = stringResource(R.string.voice_record)
    Box(
        Modifier.size(Size.touch).clip(CircleShape).background(colors.surface2)
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = label) {
                val granted = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                if (granted) actions.startRecording() else request.launch(Manifest.permission.RECORD_AUDIO)
            }
            .semantics { contentDescription = label }.testTag("micButton"),
        contentAlignment = Alignment.Center,
    ) { Icon(VoiceIcons.Mic, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp)) }
}

/** The composer's row while a take is being made or waits for its decision. */
@Composable
internal fun RecorderBar(state: ChatThreadUiState, actions: RecorderActions) {
    when (val r = state.recorder) {
        is RecorderState.Recording -> RecordingRow(r, actions)
        is RecorderState.Recorded -> RecordedRow(r, state.voiceSending, actions)
        else -> Unit
    }
}

@Composable
private fun RecordingRow(state: RecorderState.Recording, actions: RecorderActions) {
    val colors = PlimailTheme.colors
    val left = VOICE_MAX_MS - state.elapsedMs
    Row(
        Modifier.fillMaxWidth().padding(start = 4.dp, end = 12.dp, top = 8.dp, bottom = 8.dp).testTag("recordingBar"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val cancel = stringResource(R.string.voice_cancel_recording)
        Box(
            Modifier.size(Size.touch).clip(CircleShape).clickable(role = Role.Button, onClick = actions::cancelRecording).semantics { contentDescription = cancel }.testTag("recordCancel"),
            contentAlignment = Alignment.Center,
        ) { Icon(Symbols.Delete, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp)) }
        val recording = stringResource(R.string.voice_recording_time, voiceClock(state.elapsedMs))
        Row(
            Modifier.weight(1f).heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp)).background(colors.surface2).padding(horizontal = 16.dp)
                .semantics(mergeDescendants = true) { contentDescription = recording },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.size(10.dp).background(colors.warning, CircleShape))
            Text(voiceClock(state.elapsedMs), style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.Medium), color = colors.ink, modifier = Modifier.testTag("recordTime"))
            Box(Modifier.weight(1f).height(4.dp).clip(RoundedCornerShape(2.dp)).background(colors.line)) {
                Box(Modifier.fillMaxHeight().fillMaxWidth((state.level / 100f).coerceIn(0.04f, 1f)).background(colors.ink2))
            }
            // The last half minute counts down.
            if (left in 0..30_000) {
                Text(stringResource(R.string.voice_left, voiceClock(left)), style = TextStyle(fontSize = 12.sp), color = colors.warningInk, modifier = Modifier.testTag("recordLeft"))
            }
        }
        val stop = stringResource(R.string.voice_stop)
        Box(
            Modifier.size(Size.touch).clip(CircleShape).background(colors.primary).clickable(role = Role.Button, onClick = actions::stopRecording)
                .semantics { contentDescription = stop }.testTag("recordStop"),
            contentAlignment = Alignment.Center,
        ) { Icon(VoiceIcons.Stop, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(22.dp)) }
    }
}

@Composable
private fun RecordedRow(take: RecorderState.Recorded, sending: Boolean, actions: RecorderActions) {
    val colors = PlimailTheme.colors
    val playback by LocalVoicePlayback.current.collectAsState()
    val phase = playback.phaseOf(PlaybackState.DRAFT)
    val position = playback.positionOf(PlaybackState.DRAFT)
    val progress = if (take.durationMs > 0) (position.toFloat() / take.durationMs).coerceIn(0f, 1f) else 0f
    Row(
        Modifier.fillMaxWidth().padding(start = 4.dp, end = 12.dp, top = 8.dp, bottom = 8.dp).testTag("recordedBar"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val delete = stringResource(R.string.voice_cancel)
        Box(
            Modifier.size(Size.touch).clip(CircleShape).clickable(enabled = !sending, role = Role.Button, onClick = actions::cancelRecording)
                .semantics { contentDescription = delete }.testTag("recordDelete"),
            contentAlignment = Alignment.Center,
        ) { Icon(Symbols.Delete, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp)) }
        Row(
            Modifier.weight(1f).clip(RoundedCornerShape(24.dp)).background(colors.surface2).padding(start = 2.dp, end = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            PlayButton(playing = phase == PlayPhase.Playing, loading = phase == PlayPhase.Loading, tint = colors.ink, tag = "draftPlay", onClick = actions::toggleDraftVoice)
            Box(Modifier.weight(1f)) {
                Waveform(
                    bars = take.waveform,
                    progress = progress,
                    ink = colors.ink,
                    valueText = stringResource(R.string.voice_position_value, voiceClock(position), voiceClock(take.durationMs)),
                    tag = "draftWave",
                    onSeek = actions::seekDraftVoice,
                )
            }
            Text(
                voiceClock(if (phase == PlayPhase.Playing || position > 0) position else take.durationMs),
                style = TextStyle(fontSize = 13.sp),
                color = colors.ink2,
                modifier = Modifier.testTag("draftTime"),
            )
        }
        val send = stringResource(if (sending) R.string.voice_sending else R.string.voice_send)
        Box(
            Modifier.size(Size.touch).clip(CircleShape).background(colors.primary).clickable(enabled = !sending, role = Role.Button, onClick = actions::sendVoice)
                .semantics { contentDescription = send }.testTag("recordSend"),
            contentAlignment = Alignment.Center,
        ) {
            if (sending) {
                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.onPrimary)
            } else {
                Icon(Symbols.ArrowUpward, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(22.dp))
            }
        }
    }
}

/** The line over the composer about the recorder: a limit that stopped the take, or a problem with the microphone. */
@Composable
internal fun RecorderNotice(state: RecorderState, actions: RecorderActions) {
    val colors = PlimailTheme.colors
    val context = LocalContext.current
    val text = when {
        state is RecorderState.Recorded && state.limit == VoiceLimit.Duration -> R.string.voice_limit_duration
        state is RecorderState.Recorded && state.limit == VoiceLimit.Size -> R.string.voice_limit_size
        state is RecorderState.Problem -> when (state.problem) {
            RecorderProblem.PermissionDenied -> R.string.voice_permission_denied
            RecorderProblem.PermissionBlocked -> R.string.voice_permission_blocked
            RecorderProblem.Unavailable -> R.string.voice_unavailable
            RecorderProblem.TooShort -> R.string.voice_too_short
        }
        else -> return
    }
    val shape = RoundedCornerShape(14.dp)
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(shape).background(colors.surface2).border(1.dp, colors.lineStrong, shape)
            .padding(start = 16.dp, end = 6.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("recorderNotice"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(text), style = TextStyle(fontSize = 14.sp), color = colors.warningInk, modifier = Modifier.weight(1f).padding(vertical = 10.dp))
        if (state is RecorderState.Problem) {
            if (state.problem == RecorderProblem.PermissionBlocked) {
                NoticeButton(stringResource(R.string.voice_open_settings), "recorderSettings") {
                    actions.dismissRecorderProblem()
                    context.startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                }
            }
            NoticeButton(stringResource(R.string.chat_close), "recorderDismiss", actions::dismissRecorderProblem)
        }
    }
}

@Composable
private fun NoticeButton(label: String, tag: String, onClick: () -> Unit) {
    Box(
        Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 10.dp).testTag(tag),
        contentAlignment = Alignment.Center,
    ) { Text(label, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold), color = PlimailTheme.colors.ink) }
}
