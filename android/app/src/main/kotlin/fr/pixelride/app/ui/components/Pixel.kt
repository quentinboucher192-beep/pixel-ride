package fr.pixelride.app.ui.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.text.KeyboardOptions
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import kotlinx.coroutines.launch

/** Ombre portée « pixel » : un bloc plein décalé en bas à droite. */
fun Modifier.pixelShadow(color: Color = Color.Black, offset: Dp = 4.dp): Modifier = drawBehind {
    val o = offset.toPx()
    drawRect(color, topLeft = Offset(o, o), size = Size(size.width, size.height))
}

/** Panneau rétro : fond sombre, bordure épaisse, ombre pixel. */
@Composable
fun PixelPanel(
    modifier: Modifier = Modifier,
    border: Color = Px.Ink,
    background: Color = Px.Night1,
    padding: Dp = 12.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = modifier
            .pixelShadow()
            .background(background)
            .border(2.dp, border, RectangleShape)
            .padding(padding),
        content = content,
    )
}

/** Bouton rétro : bordure, ombre et enfoncement au toucher. */
@Composable
fun PixelButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    color: Color = Px.Cyan,
    textColor: Color = Px.Night0,
    enabled: Boolean = true,
    big: Boolean = false,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val shift = if (pressed && enabled) 3.dp else 0.dp
    val bg = if (enabled) color else Px.Ink
    Box(
        modifier = modifier
            .heightIn(min = if (big) 64.dp else 44.dp)
            .offset(shift, shift)
            .then(if (pressed || !enabled) Modifier else Modifier.pixelShadow())
            .background(bg)
            .border(2.dp, if (enabled) Px.White.copy(alpha = 0.35f) else Px.Night2, RectangleShape)
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = if (big) 16.dp else 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            style = (if (big) PxText.Title else PxText.TitleS).copy(color = if (enabled) textColor else Px.Grey),
            textAlign = TextAlign.Center,
        )
    }
}

/** Petit bouton texte, discret (barre du haut, liens). */
@Composable
fun PixelLink(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, color: Color = Px.Cyan) {
    Box(
        modifier = modifier
            .heightIn(min = 44.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = PxText.Label.copy(color = color))
    }
}

/**
 * Bouton à maintenir appuyé [holdMs] ms (la jauge se remplit) avant de déclencher [onConfirmed] :
 * évite un arrêt accidentel.
 */
@Composable
fun HoldButton(
    text: String,
    onConfirmed: () -> Unit,
    modifier: Modifier = Modifier,
    color: Color = Px.Red,
    holdMs: Int = 1500,
    enabled: Boolean = true,
) {
    val progress = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val confirm by rememberUpdatedState(onConfirmed)
    Box(
        modifier = modifier
            .heightIn(min = 64.dp)
            .pixelShadow()
            .background(if (enabled) Px.Night2 else Px.Ink)
            .border(2.dp, if (enabled) color else Px.Night2, RectangleShape)
            .drawBehind {
                drawRect(color.copy(alpha = 0.55f), size = Size(size.width * progress.value, size.height))
            }
            .pointerInput(enabled) {
                if (!enabled) return@pointerInput
                detectTapGestures(
                    onPress = {
                        var fired = false
                        val anim = scope.launch {
                            progress.snapTo(0f)
                            progress.animateTo(1f, tween(holdMs, easing = LinearEasing))
                            fired = true
                            confirm()
                        }
                        tryAwaitRelease()
                        if (!fired) anim.cancel()
                        scope.launch { progress.animateTo(0f, tween(150)) }
                    },
                )
            }
            .padding(horizontal = 12.dp, vertical = 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = PxText.Title.copy(color = if (enabled) Px.White else Px.Grey), textAlign = TextAlign.Center)
    }
}

/** Barre de titre : retour, titre, actions. */
@Composable
fun PixelTopBar(title: String, onBack: (() -> Unit)? = null, actions: @Composable () -> Unit = {}) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Px.Night1)
            .border(width = 2.dp, color = Px.Ink, shape = RectangleShape)
            .padding(horizontal = 4.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) PixelLink("◀ RETOUR", onBack)
        Text(
            text = title,
            style = PxText.Title.copy(color = Px.Yellow),
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 8.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        actions()
    }
}

/** Case du HUD : libellé + valeur (+ unité). */
@Composable
fun StatTile(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    accent: Color = Px.Cyan,
    sub: String? = null,
    valueStyle: TextStyle = PxText.Value,
) {
    Column(
        modifier = modifier
            .background(Px.Night1)
            .border(2.dp, Px.Ink, RectangleShape)
            .padding(horizontal = 8.dp, vertical = 6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .size(6.dp)
                    .background(accent),
            )
            Spacer(Modifier.width(6.dp))
            Text(label, style = PxText.Label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Text(value, style = valueStyle.copy(color = Px.White), maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (sub != null) Text(sub, style = PxText.BodyS, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** Jauge horizontale pixelisée (0..1). */
@Composable
fun PixelProgress(progress: Float, modifier: Modifier = Modifier, color: Color = Px.Green) {
    Box(
        modifier = modifier
            .heightIn(min = 12.dp)
            .background(Px.Night0)
            .border(2.dp, Px.Ink, RectangleShape),
    ) {
        Box(
            Modifier
                .fillMaxHeight()
                .fillMaxWidth(progress.coerceIn(0f, 1f))
                .heightIn(min = 12.dp)
                .background(color),
        )
    }
}

/** Champ de saisie au style rétro. */
@Composable
fun PixelTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    keyboardType: KeyboardType = KeyboardType.Text,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    singleLine: Boolean = true,
    trailing: (@Composable () -> Unit)? = null,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.fillMaxWidth(),
        label = { Text(label, style = PxText.Label) },
        placeholder = placeholder?.let { { Text(it, style = PxText.Body.copy(color = Px.Grey)) } },
        textStyle = PxText.Body.copy(color = Px.White),
        singleLine = singleLine,
        shape = RectangleShape,
        visualTransformation = visualTransformation,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        trailingIcon = trailing,
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = Px.Cyan,
            unfocusedBorderColor = Px.Ink,
            focusedContainerColor = Px.Night0,
            unfocusedContainerColor = Px.Night0,
            cursorColor = Px.Cyan,
            focusedLabelColor = Px.Cyan,
            unfocusedLabelColor = Px.Grey,
        ),
    )
}

/** Boîte de dialogue rétro à deux ou trois boutons. */
@Composable
fun PixelDialog(
    title: String,
    text: String,
    confirmText: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    dismissText: String = "ANNULER",
    confirmColor: Color = Px.Cyan,
    extra: (@Composable () -> Unit)? = null,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        shape = RectangleShape,
        containerColor = Px.Night1,
        title = { Text(title, style = PxText.Title.copy(color = Px.Yellow)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(text, style = PxText.Body)
                extra?.invoke()
            }
        },
        confirmButton = { PixelButton(confirmText, onConfirm, color = confirmColor) },
        dismissButton = { PixelButton(dismissText, onDismiss, color = Px.Night2, textColor = Px.Light) },
    )
}

/** Bandeau d'information ou d'erreur. */
@Composable
fun Banner(text: String, color: Color = Px.Orange, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(color.copy(alpha = 0.15f))
            .border(2.dp, color, RectangleShape)
            .padding(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, style = PxText.Body.copy(color = Px.White), modifier = Modifier.weight(1f))
        action?.invoke()
    }
}
