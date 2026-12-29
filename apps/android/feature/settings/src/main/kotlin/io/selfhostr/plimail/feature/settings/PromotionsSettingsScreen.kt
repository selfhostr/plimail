package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.feature.maillist.data.PromoFailure

@Composable
fun PromotionsSettingsRoute(onBack: () -> Unit, viewModel: PromotionsSettingsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(viewModel) {
        viewModel.refresh()
        onPauseOrDispose {}
    }
    PromotionsSettingsScreen(
        state,
        object : PromoActions {
            override fun back() = onBack()
            override fun retry() = viewModel.refresh()
            override fun toggle(accountId: String, on: Boolean) = viewModel.toggle(accountId, on)
            override fun accept() = viewModel.accept()
            override fun decline() = viewModel.decline()
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PromotionsSettingsScreen(state: PromoSettingsUiState, actions: PromoActions) {
    state.question?.let { question ->
        ModalBottomSheet(
            onDismissRequest = actions::decline,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = PlimailTheme.colors.canvas,
        ) { PromotionsQuestion(question, actions) }
    }
    SettingsSubScreen(stringResource(R.string.settings_promotions), onBack = actions::back) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Footnote(stringResource(R.string.promo_intro))
            when {
                state.loading -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
                }
                state.failed -> {
                    Footnote(stringResource(R.string.promo_load_error))
                    TextButton(onClick = actions::retry) { Text(stringResource(R.string.promo_retry)) }
                }
                else -> {
                    if (state.offline) Footnote(stringResource(R.string.promo_offline))
                    PageLabel(stringResource(R.string.promo_section), Modifier.padding(top = 8.dp))
                    IosCard {
                        state.accounts.forEachIndexed { i, row ->
                            AccountSwitch(row, offline = state.offline, line = i < state.accounts.lastIndex, actions)
                        }
                    }
                    state.work?.let { work ->
                        val text = when {
                            !work.done -> if (work.filing) R.string.promo_filing else R.string.promo_returning
                            work.failed -> if (work.filing) R.string.promo_file_failed else R.string.promo_back_failed
                            else -> null
                        }
                        text?.let { Footnote(stringResource(it)) }
                    }
                }
            }
        }
    }
}

@Composable
private fun AccountSwitch(row: PromoRow, offline: Boolean, line: Boolean, actions: PromoActions) {
    val colors = PlimailTheme.colors
    val enabled = row.available && !offline && !row.busy
    val why = when {
        !row.available -> when (row.reason) {
            "gmail" -> R.string.promo_gmail
            "jmap" -> R.string.promo_jmap
            else -> R.string.promo_read_only
        }
        row.failure != null -> when (row.failure) {
            PromoFailure.NoMove -> R.string.promo_no_move
            PromoFailure.Gmail -> R.string.promo_gmail
            PromoFailure.ReadOnly -> R.string.promo_read_only
            PromoFailure.Unreachable -> R.string.promo_unreachable
            PromoFailure.Other -> R.string.promo_error
        }
        row.folderMissing -> R.string.promo_folder_missing
        row.trial -> R.string.promo_trial
        row.byProvider -> R.string.promo_by_provider
        else -> null
    }
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth()
                .toggleable(value = row.on, enabled = enabled, role = Role.Switch) { actions.toggle(row.accountId, it) }
                .heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(Modifier.size(10.dp).clip(CircleShape).background(Color(row.color)))
            Column(Modifier.weight(1f)) {
                Text(row.name, style = TextStyle(fontSize = 16.sp), color = colors.ink)
                why?.let { Text(stringResource(it), style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp), color = colors.ink2) }
            }
            if (row.busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
            Switch(
                checked = row.on,
                onCheckedChange = null,
                enabled = enabled,
                modifier = Modifier.alpha(if (enabled) 1f else 0.5f),
                colors = SwitchDefaults.colors(checkedTrackColor = colors.info, checkedBorderColor = colors.info),
            )
        }
        if (line) RowLine()
    }
}

@Composable
fun PromotionsQuestion(question: PromoQuestion, actions: PromoActions) {
    val filing = question is PromoQuestion.FileRecent
    val title = when {
        filing && question.count > 1 -> stringResource(R.string.promo_recent_many, question.count)
        filing -> stringResource(R.string.promo_recent_one)
        question.count > 1 -> stringResource(R.string.promo_back_many, question.count)
        else -> stringResource(R.string.promo_back_one)
    }
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            title,
            style = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
            color = PlimailTheme.colors.ink,
            modifier = Modifier.semantics { heading() },
        )
        PrimaryButton(stringResource(if (filing) R.string.promo_recent_yes else R.string.promo_back_yes), actions::accept)
        SecondaryButton(stringResource(if (filing) R.string.promo_recent_no else R.string.promo_back_no), actions::decline)
    }
}
