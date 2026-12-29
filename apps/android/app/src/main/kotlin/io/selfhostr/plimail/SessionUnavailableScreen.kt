package io.selfhostr.plimail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space

/**
 * The session is stored but the phone's Keystore cannot open it right now (just after a reboot, busy). Nothing
 * is wiped: "Réessayer" reads it again, as does coming back to the app; "Se déconnecter" gives up on it.
 */
@Composable
fun SessionUnavailableScreen(
    onRetry: () -> Unit,
    onSignOut: () -> Unit,
    /** What is being moved and the sign-out just asked for would lose. */
    movesAtStake: Int = 0,
    onAnyway: () -> Unit = {},
    onStay: () -> Unit = {},
) {
    if (movesAtStake > 0) {
        AlertDialog(
            onDismissRequest = onStay,
            text = { Text(pluralStringResource(io.selfhostr.plimail.core.ui.R.plurals.moves_at_stake, movesAtStake, movesAtStake)) },
            confirmButton = {
                TextButton(onClick = onAnyway) {
                    Text(stringResource(io.selfhostr.plimail.core.ui.R.string.move_sign_out_anyway), color = PlimailTheme.colors.warningInk)
                }
            },
            // Read again, the session lets it end.
            dismissButton = {
                TextButton(onClick = { onStay(); onRetry() }) { Text(stringResource(io.selfhostr.plimail.core.ui.R.string.move_try_again)) }
            },
        )
    }
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(modifier = Modifier.safeDrawingPadding().padding(Space.s12), verticalArrangement = Arrangement.spacedBy(Space.s6)) {
            Text(stringResource(R.string.session_unavailable_title), style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(R.string.session_unavailable_text), style = MaterialTheme.typography.bodyMedium, color = PlimailTheme.colors.ink2)
            SecondaryButton(stringResource(R.string.session_unavailable_retry), onClick = onRetry)
            SecondaryButton(stringResource(R.string.session_unavailable_sign_out), onClick = onSignOut)
        }
    }
}
