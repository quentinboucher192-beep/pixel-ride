package fr.pixelride.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelDialog
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelProgress
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.model.SimulationResponse
import fr.pixelride.core.model.Sport
import fr.pixelride.core.model.StravaStatus
import kotlin.math.roundToInt

/** Accélérations proposées sur le téléphone (×1 = temps réel, trop long pour un essai). */
val SIM_FACTORS = listOf(10, 30, 60, 120, 300)

/** Durée réelle approximative d'une simulation (même estimation que l'admin du site). */
fun simRealMinutes(distanceM: Double, flatKmh: Double, factor: Int): Double =
    distanceM / 1000.0 / (flatKmh * 0.85) * 3600.0 / factor / 60.0

private fun fmtMinutes(m: Double): String = when {
    m < 1 -> "moins d'une minute"
    m < 90 -> "${m.roundToInt()} min"
    else -> "${(m / 60).toInt()} h ${(m % 60).roundToInt().toString().padStart(2, '0')}"
}

/**
 * SIMULATION : un sportif virtuel (selon le sport du parcours) le parcourt sur le serveur, en temps
 * accéléré ; tout le site affiche ce direct. À l'arrivée, l'activité part sur Strava si on le veut.
 */
@Composable
fun SimulationPanel(
    routeId: String,
    routeDistM: Double,
    sport: Sport,
    current: SimulationResponse?,
    strava: StravaStatus?,
    busy: Boolean,
    error: String?,
    info: String?,
    onStart: (factor: Int, kmh: Double, strava: Boolean?) -> Unit,
    onStop: () -> Unit,
    onOpenLive: (String) -> Unit,
) {
    var factorIdx by remember { mutableIntStateOf(SIM_FACTORS.indexOf(60)) }
    var speedIdx by remember(sport) { mutableIntStateOf(sport.simSpeeds.indexOf(sport.simFlatKmh).coerceAtLeast(0)) }
    val kmh = sport.simSpeeds[speedIdx.coerceIn(0, sport.simSpeeds.lastIndex)]
    var toStrava by remember { mutableStateOf<Boolean?>(null) }
    var confirmStop by remember { mutableStateOf(false) }
    val factor = SIM_FACTORS[factorIdx]
    val session = current?.session

    if (confirmStop) {
        PixelDialog(
            title = "ARRÊTER ?",
            text = "La simulation s'arrête et rejoint les replays. Arrêtée avant l'arrivée, elle n'est pas envoyée sur Strava " +
                "(bouton ENVOYER SUR STRAVA dans l'historique si besoin).",
            confirmText = "ARRÊTER",
            confirmColor = Px.Red,
            onConfirm = {
                confirmStop = false
                onStop()
            },
            onDismiss = { confirmStop = false },
        )
    }

    PixelPanel(Modifier.fillMaxWidth(), border = Px.Yellow) {
        Text("SIMULATION", style = PxText.TitleS.copy(color = Px.Yellow))
        Text(
            "Un ${sport.virtualName} (parcours ${sport.label.lowercase()}) le parcourt sur le serveur, en temps accéléré : tout le site affiche ce direct " +
                "(mention SIMULATION). Un vrai enregistrement l'arrête aussitôt.",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 6.dp),
        )
        error?.let { Text(it, style = PxText.Body.copy(color = Px.Red), modifier = Modifier.padding(top = 8.dp)) }
        info?.let { Text(it, style = PxText.Body.copy(color = Px.Green), modifier = Modifier.padding(top = 8.dp)) }

        if (session != null) {
            val here = session.routeId == routeId
            val f = session.simFactor?.roundToInt() ?: 0
            Text(
                "EN COURS · ×$f" + if (here) " sur ce parcours" else " sur « ${session.routeName} »",
                style = PxText.Body.copy(color = Px.Red),
                modifier = Modifier.padding(top = 10.dp),
            )
            current.stats?.let { s ->
                PixelProgress(
                    s.progress.toFloat(),
                    Modifier
                        .fillMaxWidth()
                        .padding(top = 6.dp),
                    color = Px.Yellow,
                )
                val total = s.distDoneM + s.distRemainingM
                Text(
                    "${Fmt.km(s.distDoneM)} / ${Fmt.km(total)} · ${Fmt.duration(s.elapsedS)} simulées · ${Fmt.paceOrSpeed(s.speedKmh, sport.pace)}" +
                        if (s.arrived) " · arrivée ✓" else "",
                    style = PxText.Body,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
            Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                current.shareUrl?.takeIf { it.isNotBlank() }?.let { url ->
                    PixelButton("VOIR LE DIRECT", { onOpenLive(url) }, color = Px.Cyan, modifier = Modifier.weight(1f))
                }
                PixelButton("ARRÊTER", { confirmStop = true }, enabled = !busy, color = Px.Red, textColor = Px.White, modifier = Modifier.weight(1f))
            }
            if (here) return@PixelPanel
            Text("Lancer ici arrêtera la simulation en cours.", style = PxText.BodyS, modifier = Modifier.padding(top = 8.dp))
        }

        StepperRow(
            text = "Temps ×$factor",
            canDown = factorIdx > 0,
            canUp = factorIdx < SIM_FACTORS.lastIndex,
            onDown = { factorIdx-- },
            onUp = { factorIdx++ },
        )
        StepperRow(
            text = "${Fmt.speed(kmh).removeSuffix(",0")} km/h sur le plat" + if (sport.pace) " (${Fmt.pace(kmh)} /km)" else "",
            canDown = speedIdx > 0,
            canUp = speedIdx < sport.simSpeeds.lastIndex,
            onDown = { speedIdx-- },
            onUp = { speedIdx++ },
        )
        Text(
            "Durée réelle : environ ${fmtMinutes(simRealMinutes(routeDistM, kmh, factor))}.",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 4.dp),
        )
        val canStrava = strava?.canUpload == true && sport.stravaSim
        val sendStrava = toStrava ?: strava?.prefs?.sims ?: false
        if (canStrava) {
            YesNoRow("Créer l'activité Strava à l'arrivée", sendStrava, enabled = !busy) { toStrava = it }
        } else if (strava?.canUpload == true) {
            Text(
                "Strava n'a pas de randonnée virtuelle : cette simulation n'y sera pas envoyée.",
                style = PxText.BodyS,
                modifier = Modifier.padding(top = 6.dp),
            )
        } else {
            Text(
                "Strava non relié : RÉGLAGES → STRAVA pour envoyer l'activité à l'arrivée.",
                style = PxText.BodyS,
                modifier = Modifier.padding(top = 6.dp),
            )
        }
        PixelButton(
            if (busy) "LANCEMENT…" else "▶ LANCER LA SIMULATION",
            { onStart(factor, kmh, if (canStrava) sendStrava else null) },
            enabled = !busy,
            color = Px.Yellow,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 10.dp),
        )
    }
}

/** Ligne « − valeur + ». */
@Composable
private fun StepperRow(text: String, canDown: Boolean, canUp: Boolean, onDown: () -> Unit, onUp: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        PixelButton("−", onDown, enabled = canDown, modifier = Modifier.width(64.dp))
        Text(text, style = PxText.Body.copy(color = Px.White, textAlign = TextAlign.Center), modifier = Modifier.weight(1f).padding(horizontal = 6.dp))
        PixelButton("+", onUp, enabled = canUp, modifier = Modifier.width(64.dp))
    }
}
