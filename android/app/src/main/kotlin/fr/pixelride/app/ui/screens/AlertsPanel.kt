package fr.pixelride.app.ui.screens

import android.app.Application
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelLink
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTextField
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.model.PushStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Messages tout prêts (une main sur le guidon). */
private val QUICK_ALERTS = listOf("Je pars !", "Sommet atteint !", "Pause ravito ☕", "Dernière ligne droite")

/** Notifications aux amis abonnés sur le site (bouton 🔔 ALERTES) : envoi et préférences. */
class AlertsViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    data class Ui(
        val status: PushStatus? = null,
        val loading: Boolean = true,
        val busy: Boolean = false,
        val error: String? = null,
        val info: String? = null,
    )

    private val mutable = MutableStateFlow(Ui())
    val ui: StateFlow<Ui> = mutable.asStateFlow()

    private fun run(success: (PushStatus?) -> String? = { null }, block: suspend (fr.pixelride.core.api.PixelRideApi) -> PushStatus?) {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true, error = null, info = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                mutable.update { it.copy(busy = false, loading = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                val st = block(api)
                mutable.update { it.copy(status = st ?: it.status, busy = false, loading = false, info = success(st)) }
            } catch (e: ApiException) {
                mutable.update { it.copy(busy = false, loading = false, error = e.userMessage) }
            }
        }
    }

    fun refresh() = run { it.pushStatus() }

    fun send(text: String, onSent: () -> Unit) = run(success = { st ->
        val n = st?.subscribers ?: 0
        if (n == 0) "Personne n'est abonné pour l'instant." else "Notification envoyée à $n appareil${if (n > 1) "s" else ""}."
    }) { api ->
        val n = api.sendPush(text.trim())
        onSent()
        (mutable.value.status ?: PushStatus()).copy(subscribers = n)
    }

    fun setStart(v: Boolean) = run { it.setPushPrefs(start = v) }
    fun setFinish(v: Boolean) = run { it.setPushPrefs(finish = v) }
    fun setSims(v: Boolean) = run { it.setPushPrefs(sims = v) }
}

/**
 * `full` : avec les préférences (réglages). Sinon panneau d'envoi seul, replié derrière un bouton
 * (accueil, écran de la sortie).
 */
@Composable
fun AlertsPanel(full: Boolean, modifier: Modifier = Modifier) {
    val vm: AlertsViewModel = viewModel()
    val ui by vm.ui.collectAsStateWithLifecycle()
    var open by remember { mutableStateOf(full) }
    var draft by remember { mutableStateOf("") }
    LifecycleResumeEffect(Unit) {
        vm.refresh()
        onPauseOrDispose { }
    }
    val st = ui.status

    PixelPanel(modifier.fillMaxWidth(), border = Px.Yellow) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("🔔 NOTIFIER LES AMIS", style = PxText.TitleS.copy(color = Px.Yellow), modifier = Modifier.weight(1f))
            if (!full) PixelLink(if (open) "FERMER" else "OUVRIR", { open = !open }, color = Px.Yellow)
        }
        Text(
            when {
                st == null -> if (ui.loading) "Chargement…" else "Nombre d'abonnés indisponible."
                st.subscribers == 0 -> "Aucun ami abonné : sur le site, bouton 🔔 ALERTES (téléphone ou ordinateur)."
                else -> "${st.subscribers} appareil${if (st.subscribers > 1) "s abonnés" else " abonné"} aux alertes du site."
            },
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 4.dp),
        )
        ui.error?.let { Text(it, style = PxText.Body.copy(color = Px.Red), modifier = Modifier.padding(top = 6.dp)) }
        ui.info?.let { Text(it, style = PxText.Body.copy(color = Px.Green), modifier = Modifier.padding(top = 6.dp)) }
        if (!open) return@PixelPanel
        val canSend = !ui.busy && (st?.subscribers ?: 0) > 0
        QUICK_ALERTS.chunked(2).forEach { pair ->
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                pair.forEach { text ->
                    PixelButton(text, { vm.send(text) {} }, enabled = canSend, color = Px.Night2, textColor = Px.White, modifier = Modifier.weight(1f))
                }
            }
        }
        PixelTextField(
            value = draft,
            onValueChange = { if (it.length <= 140) draft = it },
            label = "MESSAGE (${draft.length}/140)",
            modifier = Modifier.padding(top = 8.dp),
            singleLine = false,
        )
        PixelButton(
            if (ui.busy) "…" else "ENVOYER LA NOTIFICATION",
            { vm.send(draft) { draft = "" } },
            enabled = canSend && draft.isNotBlank(),
            color = Px.Yellow,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 8.dp),
        )
        if (full && st != null) {
            Text("ENVOIS AUTOMATIQUES", style = PxText.Label, modifier = Modifier.padding(top = 12.dp))
            YesNoRow("Au départ d'une sortie (« C'est parti ! »)", st.prefs.start, enabled = !ui.busy) { vm.setStart(it) }
            YesNoRow("À l'arrivée (distance, temps, D+, replay)", st.prefs.finish, enabled = !ui.busy) { vm.setFinish(it) }
            YesNoRow("Aussi pour les simulations", st.prefs.sims, enabled = !ui.busy) { vm.setSims(it) }
        }
    }
}
