package io.selfhostr.plimail.core.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp

/** The filled button of a screen (`Scanner le QR code`, `Se connecter`); a spinner while [loading]. */
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    loading: Boolean = false,
    icon: ImageVector? = null,
) {
    Button(
        onClick = onClick,
        enabled = enabled && !loading,
        modifier = modifier.fillMaxWidth().heightIn(min = Size.button),
        shape = RoundedCornerShape(Radius.button),
    ) {
        Box(contentAlignment = Alignment.Center) {
            if (loading) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = LocalContentColor.current)
            } else {
                ButtonLabel(text, icon, FontWeight.SemiBold)
            }
        }
    }
}

/** The outlined button under a primary one (`Se connecter avec mes identifiants`). */
@Composable
fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, icon: ImageVector? = null) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.fillMaxWidth().heightIn(min = Size.button),
        shape = RoundedCornerShape(Radius.button),
        border = BorderStroke(1.dp, PlimailTheme.colors.lineStrong),
        colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = PlimailTheme.colors.ink),
    ) { ButtonLabel(text, icon, FontWeight.Medium) }
}

@Composable
private fun ButtonLabel(text: String, icon: ImageVector?, weight: FontWeight) {
    Row(horizontalArrangement = Arrangement.spacedBy(Space.s5), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) Icon(icon, contentDescription = null, modifier = Modifier.size(20.dp))
        Text(text, style = TextStyle(fontSize = FontSize.input, fontWeight = weight))
    }
}

/** The round 48 dp button of a mobile top bar (close, back). */
@Composable
fun RoundIconButton(icon: ImageVector, contentDescription: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    FilledIconButton(
        onClick = onClick,
        modifier = modifier.size(Size.touch),
        shape = CircleShape,
        colors = IconButtonDefaults.filledIconButtonColors(containerColor = PlimailTheme.colors.surface2, contentColor = PlimailTheme.colors.ink),
    ) { Icon(icon, contentDescription = contentDescription, modifier = Modifier.size(20.dp)) }
}

/**
 * A text field of the mobile mockups: its label above (13, ink 2), a 50 high box on `surface2` with a
 * `lineStrong` border and 12 corners, the error under it.
 */
@Composable
fun PlimailTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    error: String? = null,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    trailing: (@Composable () -> Unit)? = null,
    fieldModifier: Modifier = Modifier,
) {
    val colors = PlimailTheme.colors
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        Text(label, style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            placeholder = placeholder?.let { { Text(it, style = TextStyle(fontSize = FontSize.input)) } },
            isError = error != null,
            supportingText = error?.let { { Text(it) } },
            singleLine = true,
            textStyle = TextStyle(fontSize = FontSize.input, color = colors.ink),
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            visualTransformation = visualTransformation,
            trailingIcon = trailing,
            shape = RoundedCornerShape(Radius.field),
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = colors.surface2,
                unfocusedContainerColor = colors.surface2,
                errorContainerColor = colors.surface2,
                unfocusedBorderColor = colors.lineStrong,
                focusedBorderColor = colors.ink2,
                unfocusedPlaceholderColor = colors.ink3,
                focusedPlaceholderColor = colors.ink3,
            ),
            modifier = fieldModifier.fillMaxWidth().heightIn(min = Size.field),
        )
    }
}

/** Grey help text under a group of controls. */
@Composable
fun FootNote(text: String, modifier: Modifier = Modifier, center: Boolean = false) {
    Text(
        text,
        modifier = modifier,
        textAlign = if (center) androidx.compose.ui.text.style.TextAlign.Center else null,
        style = MaterialTheme.typography.bodyMedium.copy(fontSize = FontSize.md, lineHeight = FontSize.md * 1.45f),
        color = PlimailTheme.colors.ink2,
    )
}
