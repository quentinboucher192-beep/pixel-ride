package fr.pixelride.app.ui.screens

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.graphics.toColorInt
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelLink
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.app.util.openUrl
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.model.DeviceMe
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.roundToInt

/** Bornes du poids acceptées par le serveur (PUT /api/device/me). */
private const val MIN_KG = 30.0
private const val MAX_KG = 200.0

/** Personne suivie avec ce téléphone (choisie par le QR code de l'admin) et son poids. */
class PersonViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    data class Ui(
        val me: DeviceMe? = null,
        /** Poids en cours de réglage (pas encore enregistré) ; null = celui du serveur. */
        val draftKg: Double? = null,
        val loading: Boolean = true,
        val busy: Boolean = false,
        val error: String? = null,
        val info: String? = null,
    )

    private val mutable = MutableStateFlow(Ui())
    val ui: StateFlow<Ui> = mutable.asStateFlow()

    fun refresh() {
        if (mutable.value.busy) return
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                mutable.update { it.copy(loading = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                val me = api.me()
                mutable.update { it.copy(me = me, loading = false, error = null) }
            } catch (e: ApiException) {
                mutable.update { it.copy(loading = false, error = e.userMessage) }
            }
        }
    }

    fun step(deltaKg: Double) {
        val me = mutable.value.me ?: return
        val current = mutable.value.draftKg ?: me.massKg
        val next = (current + deltaKg).coerceIn(MIN_KG, MAX_KG)
        mutable.update { it.copy(draftKg = if (next == me.massKg) null else next, info = null, error = null) }
    }

    fun save() {
        val kg = mutable.value.draftKg ?: return
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true, error = null, info = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                mutable.update { it.copy(busy = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                val me = api.setMass(kg)
                mutable.update { it.copy(me = me, draftKg = null, busy = false, info = "Poids enregistré : ${formatKg(me.massKg)}.") }
            } catch (e: ApiException) {
                mutable.update { it.copy(busy = false, error = e.userMessage) }
            }
        }
    }
}

/** « 72 kg », « 72,5 kg ». */
private fun formatKg(kg: Double): String {
    val tenths = (kg * 10).roundToInt()
    return if (tenths % 10 == 0) "${tenths / 10} kg" else String.format(Locale.FRANCE, "%.1f kg", tenths / 10.0)
}

/** Couleur de la personne sur la carte commune (« #rrggbb »), jaune par défaut. */
private fun athleteColor(hex: String?): Color =
    hex?.let { runCatching { Color(it.toColorInt()) }.getOrNull() } ?: Px.Yellow

@Composable
fun PersonPanel(modifier: Modifier = Modifier) {
    val vm: PersonViewModel = viewModel()
    val ui by vm.ui.collectAsStateWithLifecycle()
    val context = LocalContext.current
    LifecycleResumeEffect(Unit) {
        vm.refresh()
        onPauseOrDispose { }
    }
    val me = ui.me
    val athlete = me?.athlete

    PixelPanel(modifier.fillMaxWidth(), border = Px.Green) {
        Text("CE TÉLÉPHONE", style = PxText.TitleS.copy(color = Px.Green))
        if (athlete == null) {
            Text(
                if (ui.loading) "Chargement…" else "Personne suivie indisponible pour l'instant.",
                style = PxText.BodyS,
                modifier = Modifier.padding(top = 6.dp),
            )
        } else {
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(14.dp)
                        .background(athleteColor(athlete.color)),
                )
                Text(
                    "Téléphone de ${athlete.name}",
                    style = PxText.Body.copy(color = Px.White),
                    modifier = Modifier
                        .weight(1f)
                        .padding(start = 8.dp),
                )
            }
            Text(
                "Les sorties enregistrées ici s'affichent sur sa page et sur la carte commune du site. " +
                    "Pour suivre quelqu'un d'autre, scannez le QR code de sa fiche (admin → PERSONNES).",
                style = PxText.BodyS,
                modifier = Modifier.padding(top = 6.dp),
            )
            if (me.pageUrl.isNotBlank()) {
                PixelLink("OUVRIR SA PAGE", { openUrl(context, me.pageUrl) }, color = Px.Green)
            }
            Text("POIDS (WATTS ET KCAL DU DIRECT)", style = PxText.Label, modifier = Modifier.padding(top = 8.dp))
            val shown = ui.draftKg ?: me.massKg
            Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                PixelButton("−", { vm.step(-1.0) }, enabled = !ui.busy && shown > MIN_KG, modifier = Modifier.width(64.dp))
                Text(
                    formatKg(shown),
                    style = PxText.Body.copy(color = Px.White, textAlign = TextAlign.Center),
                    modifier = Modifier.weight(1f),
                )
                PixelButton("+", { vm.step(1.0) }, enabled = !ui.busy && shown < MAX_KG, modifier = Modifier.width(64.dp))
            }
            PixelButton(
                if (ui.busy) "…" else "ENREGISTRER LE POIDS",
                vm::save,
                enabled = !ui.busy && ui.draftKg != null,
                color = Px.Green,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp),
            )
        }
        ui.error?.let { Text(it, style = PxText.Body.copy(color = Px.Red), modifier = Modifier.padding(top = 6.dp)) }
        ui.info?.let { Text(it, style = PxText.Body.copy(color = Px.Green), modifier = Modifier.padding(top = 6.dp)) }
    }
}
