package io.selfhostr.plimail.feature.maillist

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.feature.maillist.data.FaviconSource
import io.selfhostr.plimail.feature.maillist.data.NewsSender
import io.selfhostr.plimail.feature.maillist.data.faviconDomain

@Composable
fun NewslettersRoute(
    onBack: () -> Unit,
    onPrepareMail: (mailto: String, accountId: String, recipients: List<String>) -> Unit,
    viewModel: NewslettersViewModel = hiltViewModel(),
    favicons: FaviconHolder = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    // Read again on the way back from the browser or the composer.
    LifecycleResumeEffect(viewModel) {
        viewModel.refresh()
        onPauseOrDispose {}
    }
    val context = LocalContext.current
    LaunchedEffect(viewModel) {
        viewModel.events.collect { event ->
            when (event) {
                is NewsEvent.OpenPage -> try {
                    context.startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse(event.url)).addCategory(Intent.CATEGORY_BROWSABLE),
                    )
                } catch (_: ActivityNotFoundException) {
                    // No browser: the sender stays in « À regarder », with « Rouvrir la page ».
                }
                is NewsEvent.PrepareMail -> onPrepareMail(event.mailto, event.accountId, event.recipients)
            }
        }
    }
    val actions = object : NewsActions {
        override fun back() = onBack()
        override fun retry() = viewModel.refresh()
        override fun openSearch() = viewModel.openSearch()
        override fun closeSearch() = viewModel.closeSearch()
        override fun search(text: String) = viewModel.search(text)
        override fun ask(sender: NewsSender) = viewModel.ask(sender)
        override fun choose(old: OldMails) = viewModel.choose(old)
        override fun dismissQuestion() = viewModel.dismissQuestion()
        override fun leave() = viewModel.leave()
        override fun again(sender: NewsSender) = viewModel.again(sender)
        override fun done(sender: NewsSender) = viewModel.done(sender)
        override fun askBlock(sender: NewsSender) = viewModel.askBlock(sender)
        override fun dismissBlock() = viewModel.dismissBlock()
        override fun block() = viewModel.block()
    }
    NewslettersScreen(state, actions, favicons.source)
}

/** The senders of the last 90 days: « À regarder », « Abonnements », « Désabonnés » (web `NewslettersScreen`). */
@Composable
fun NewslettersScreen(state: NewsUiState, actions: NewsActions, favicons: FaviconSource? = null) {
    val colors = PlimailTheme.colors
    BackHandler(state.query != null, actions::closeSearch)
    state.asked?.let { QuestionSheet(it, state.old, actions) }
    state.blocking?.let { BlockDialog(it, actions) }
    CompositionLocalProvider(LocalFavicons provides favicons) {
        Column(Modifier.fillMaxSize().background(colors.canvas).statusBarsPadding()) {
            Header(state, actions)
            when {
                state.loading -> Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp, color = colors.ink2)
                }
                state.failed -> EmptyState(
                    stringResource(if (state.offline) R.string.news_offline_empty else R.string.news_load_error),
                    Symbols.Warning,
                    Modifier.fillMaxWidth(),
                    retry = actions::retry,
                )
                state.empty -> EmptyState(stringResource(R.string.news_empty), Symbols.Unsubscribe, Modifier.fillMaxWidth())
                else -> Senders(state, actions)
            }
        }
    }
}

@Composable
private fun Header(state: NewsUiState, actions: NewsActions) {
    val colors = PlimailTheme.colors
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        TopButton(Symbols.ArrowBack, stringResource(R.string.news_back), actions::back)
        val query = state.query
        if (query == null) {
            Text(
                stringResource(R.string.news_title),
                style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                modifier = Modifier.weight(1f).padding(start = 4.dp).semantics { heading() },
            )
            TopButton(Symbols.Search, stringResource(R.string.news_search), actions::openSearch)
        } else {
            val focus = remember { FocusRequester() }
            LaunchedEffect(Unit) { focus.requestFocus() }
            val hint = stringResource(R.string.news_search)
            Box(Modifier.weight(1f).padding(horizontal = 4.dp)) {
                BasicTextField(
                    value = query,
                    onValueChange = actions::search,
                    singleLine = true,
                    textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    modifier = Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = hint },
                )
                if (query.isEmpty()) Text(hint, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
            }
            TopButton(Symbols.Close, stringResource(R.string.news_search_close), actions::closeSearch)
        }
    }
}

@Composable
private fun TopButton(icon: ImageVector, label: String, onClick: () -> Unit) {
    Box(
        Modifier.size(48.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = PlimailTheme.colors.ink, modifier = Modifier.size(22.dp)) }
}

@Composable
private fun Senders(state: NewsUiState, actions: NewsActions) {
    val colors = PlimailTheme.colors
    val sections = listOf(
        NewsSection.Watch to R.string.news_watch,
        NewsSection.Subscriptions to R.string.news_subscriptions,
        NewsSection.Left to R.string.news_left,
    ).map { (section, title) -> Triple(section, title, state.senders.filter { sectionOf(it) == section }) }
    LazyColumn(
        Modifier.fillMaxSize().navigationBarsPadding(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 96.dp),
    ) {
        if (state.offline) item(key = "offline") { Note(stringResource(R.string.news_offline)) }
        if (state.senders.isEmpty()) item(key = "nomatch") { Note(stringResource(R.string.news_no_match)) }
        sections.forEach { (section, title, rows) ->
            if (rows.isEmpty()) return@forEach
            item(key = section.name) {
                Text(
                    stringResource(title),
                    style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.padding(top = 16.dp, bottom = 8.dp).semantics { heading() },
                )
            }
            itemsIndexed(rows, key = { _, s -> s.key }) { i, sender ->
                val top = if (i == 0) 14.dp else 0.dp
                val bottom = if (i == rows.lastIndex) 14.dp else 0.dp
                val shape = RoundedCornerShape(top, top, bottom, bottom)
                Column(Modifier.fillMaxWidth().clip(shape).background(colors.surface)) {
                    if (i > 0) RowDivider()
                    SenderRow(sender, section, state, actions)
                }
            }
        }
        if (state.truncated) item(key = "truncated") { Note(stringResource(R.string.news_truncated, state.total)) }
    }
}

@Composable
private fun Note(text: String) =
    Text(text, style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp), color = PlimailTheme.colors.ink2, modifier = Modifier.padding(vertical = 8.dp))

@Composable
private fun whenText(iso: String?, state: NewsUiState): String = when (val n = daysSince(iso, state.now)) {
    0 -> stringResource(R.string.news_today)
    1 -> stringResource(R.string.news_yesterday)
    else -> stringResource(R.string.news_days_ago, n)
}

/** The line under the name, and whether it asks for attention. */
@Composable
private fun statusLine(s: NewsSender, section: NewsSection, state: NewsUiState): Pair<String, Boolean> {
    if (section == NewsSection.Subscriptions) {
        return when (val rate = rateOf(s.count)) {
            is NewsRate.PerDay -> stringResource(R.string.news_per_day, rate.n)
            is NewsRate.PerWeek -> stringResource(R.string.news_per_week, rate.n)
            is NewsRate.PerMonth -> stringResource(R.string.news_per_month, rate.n)
        } to false
    }
    return when {
        s.blocked -> stringResource(R.string.news_blocked) to false
        s.writesAgain != null -> stringResource(R.string.news_writes_again, s.writesAgain) to true
        section == NewsSection.Left -> stringResource(R.string.news_done_on, whenText(s.stateAt, state)) + "\n" + stringResource(R.string.news_may_still) to false
        s.doubtful -> stringResource(R.string.news_doubtful) to true
        s.state == "page" -> stringResource(R.string.news_page_opened, whenText(s.stateAt, state)) to false
        s.state == "mail" -> stringResource(R.string.news_mail_ready, whenText(s.stateAt, state)) to false
        else -> stringResource(R.string.news_failed) to true
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SenderRow(s: NewsSender, section: NewsSection, state: NewsUiState, actions: NewsActions) {
    val colors = PlimailTheme.colors
    val (line, warn) = statusLine(s, section, state)
    val enabled = !state.offline && s.key !in state.busy
    // The one button of a subscription sits beside the name, under it when the text is large.
    val beside = section == NewsSection.Subscriptions && androidx.compose.ui.platform.LocalDensity.current.fontScale <= 1.15f

    @Composable
    fun action(label: Int, onClick: () -> Unit) {
        val text = stringResource(label)
        val named = "$text, ${s.name}"
        OutlinedButton(
            onClick = onClick,
            enabled = enabled,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, colors.lineStrong),
            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
            modifier = Modifier.heightIn(min = 44.dp).semantics { contentDescription = named },
        ) { Text(text, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium), color = if (enabled) colors.ink else colors.ink3) }
    }

    @Composable
    fun subscriptionAction() = if (s.method == "none") {
        action(R.string.news_block) { actions.askBlock(s) }
    } else {
        action(R.string.news_unsubscribe) { actions.ask(s) }
    }

    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        SenderAvatar(
            initial = s.name.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "?",
            background = colors.selected,
            domain = faviconDomain(s.address),
            chosen = false,
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                state.accounts[s.accountId]?.let { chip ->
                    val account = stringResource(R.string.news_account, chip.name)
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Color(chip.color)).semantics { contentDescription = account })
                }
                Text(s.name, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = colors.ink)
            }
            Text(line, style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp), color = if (warn) colors.warningInk else colors.ink2)
            if (!beside) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    when (section) {
                        NewsSection.Subscriptions -> subscriptionAction()
                        NewsSection.Left -> Unit
                        NewsSection.Watch -> if (s.doubtful || s.writesAgain != null) {
                            action(R.string.news_block) { actions.askBlock(s) }
                        } else if (s.lastMessageId != null) {
                            if (s.method != "none") {
                                val again = when (s.state) {
                                    "mail" -> R.string.news_write_again
                                    "page" -> R.string.news_open_again
                                    else -> R.string.news_open_page
                                }
                                action(again) { actions.again(s) }
                            }
                            action(R.string.news_done) { actions.done(s) }
                        }
                    }
                }
            }
        }
        if (beside) Box(Modifier.align(Alignment.CenterVertically)) { subscriptionAction() }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun QuestionSheet(sender: NewsSender, old: OldMails, actions: NewsActions) {
    ModalBottomSheet(
        onDismissRequest = actions::dismissQuestion,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = PlimailTheme.colors.canvas,
    ) { UnsubscribeQuestion(sender, old, actions) }
}

/** The one question: what happens (the site of a page is named before it opens), and what becomes of the old mails. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun UnsubscribeQuestion(sender: NewsSender, old: OldMails, actions: NewsActions) {
    val colors = PlimailTheme.colors
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            stringResource(R.string.news_ask_title, sender.name),
            style = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
            modifier = Modifier.semantics { heading() },
        )
        val site = sender.site ?: sender.address
        val text = when (sender.method) {
            "one-click" -> stringResource(R.string.news_ask_one_click, sender.name)
            "page" -> stringResource(R.string.news_ask_page, sender.name, site)
            else -> stringResource(R.string.news_ask_mail)
        } + if (sender.unchecked) " " + stringResource(R.string.news_unchecked) else ""
        Text(
            buildAnnotatedString {
                append(text)
                val at = if (sender.method == "page") text.indexOf(site) else -1
                if (at >= 0) addStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = colors.ink), at, at + site.length)
            },
            style = TextStyle(fontSize = 15.sp, lineHeight = 21.sp),
            color = colors.ink2,
        )
        if (sender.count > 0) {
            var open by remember { mutableStateOf(false) }
            FlowRow(
                Modifier.fillMaxWidth().border(1.dp, colors.line, RoundedCornerShape(12.dp)).padding(horizontal = 14.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    if (sender.count > 1) stringResource(R.string.news_old_many, sender.count) else stringResource(R.string.news_old_one),
                    style = TextStyle(fontSize = 15.sp),
                    color = colors.ink,
                    modifier = Modifier.align(Alignment.CenterVertically).padding(end = 8.dp),
                )
                Box {
                    Row(
                        Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(8.dp)).background(colors.surface2)
                            .clickable(role = Role.DropdownList) { open = true }.padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(stringResource(old.label()), style = TextStyle(fontSize = 15.sp), color = colors.ink)
                        Icon(Symbols.ExpandMore, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp))
                    }
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = colors.surfaceRaised) {
                        OldMails.entries.forEach { choice ->
                            DropdownMenuItem(
                                text = { Text(stringResource(choice.label()), style = TextStyle(fontSize = 16.sp), color = colors.ink) },
                                onClick = {
                                    open = false
                                    actions.choose(choice)
                                },
                            )
                        }
                    }
                }
            }
        }
        val confirm = when (sender.method) {
            "page" -> R.string.news_open_page
            "mail" -> R.string.news_write_again
            else -> R.string.news_unsubscribe
        }
        PrimaryButton(stringResource(confirm), actions::leave)
        SecondaryButton(stringResource(R.string.news_cancel), actions::dismissQuestion)
    }
}

private fun OldMails.label() = when (this) {
    OldMails.Keep -> R.string.news_keep
    OldMails.Archive -> R.string.news_archive
    OldMails.Trash -> R.string.news_trash
}

@Composable
private fun BlockDialog(sender: NewsSender, actions: NewsActions) {
    val colors = PlimailTheme.colors
    AlertDialog(
        onDismissRequest = actions::dismissBlock,
        containerColor = colors.surfaceRaised,
        title = { Text(stringResource(R.string.news_block_title, sender.name), style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold), color = colors.ink) },
        text = { Text(stringResource(R.string.news_block_body), style = TextStyle(fontSize = 15.sp), color = colors.ink2) },
        confirmButton = { TextButton(onClick = actions::block) { Text(stringResource(R.string.news_block)) } },
        dismissButton = { TextButton(onClick = actions::dismissBlock) { Text(stringResource(R.string.news_cancel)) } },
    )
}
