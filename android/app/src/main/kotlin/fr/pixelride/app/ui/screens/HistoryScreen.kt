package fr.pixelride.app.ui.screens

import android.app.Application
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.data.db.RideEntity
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelDialog
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTopBar
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.app.util.shareLiveLink
import fr.pixelride.core.format.Fmt
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class HistoryViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    data class Item(val ride: RideEntity, val isActive: Boolean)

    val items: StateFlow<List<Item>?> = combine(
        container.db.rideDao().observeAll(),
        container.settings.settings,
    ) { rides, settings ->
        val activeId = settings.activeRecording?.sessionId
        rides.map { Item(it, it.sessionId == activeId) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    /** Supprime la sortie de l'historique local (et ses messages). Le serveur n'est pas modifié. */
    fun delete(sessionId: String) {
        viewModelScope.launch {
            if (container.settings.current().activeRecording?.sessionId == sessionId) return@launch
            container.db.messageDao().deleteForSession(sessionId)
            container.db.rideDao().delete(sessionId)
        }
    }
}

private fun statusLabel(status: String): Pair<String, androidx.compose.ui.graphics.Color> = when (status) {
    "live" -> "EN COURS" to Px.Red
    "finishing" -> "ENVOI EN COURS" to Px.Orange
    "finished" -> "STAGE CLEAR" to Px.Green
    "closed" -> "CLOSE PAR LE SERVEUR" to Px.Grey
    else -> status.uppercase() to Px.Grey
}

@Composable
fun HistoryScreen(onBack: () -> Unit) {
    val vm: HistoryViewModel = viewModel()
    val items by vm.items.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var toDelete by remember { mutableStateOf<RideEntity?>(null) }

    toDelete?.let { ride ->
        PixelDialog(
            title = "EFFACER ?",
            text = "Effacer « ${ride.routeName} » du ${Fmt.date(ride.startedAt)} de l'historique du téléphone ? Le replay reste disponible sur le site.",
            confirmText = "EFFACER",
            confirmColor = Px.Red,
            onConfirm = {
                vm.delete(ride.sessionId)
                toDelete = null
            },
            onDismiss = { toDelete = null },
        )
    }

    Column(Modifier.fillMaxSize()) {
        PixelTopBar(title = "HISTORIQUE", onBack = onBack)
        val list = items
        when {
            list == null -> Text("Chargement…", style = PxText.Body, modifier = Modifier.padding(16.dp))
            list.isEmpty() -> Text(
                "Aucune sortie enregistrée sur ce téléphone pour l'instant.",
                style = PxText.Body,
                modifier = Modifier.padding(16.dp),
            )
            else -> LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(list, key = { it.ride.sessionId }) { item ->
                    RideCard(
                        item,
                        onShare = { runCatching { shareLiveLink(context, item.ride.routeName, item.ride.shareUrl) } },
                        onDelete = { toDelete = item.ride },
                    )
                }
            }
        }
    }
}

@Composable
private fun RideCard(item: HistoryViewModel.Item, onShare: () -> Unit, onDelete: () -> Unit) {
    val r = item.ride
    val (label, color) = statusLabel(r.status)
    PixelPanel(Modifier.fillMaxWidth(), border = color) {
        Text(r.routeName, style = PxText.Title, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(
            "${Fmt.date(r.startedAt)} · ${Fmt.clock(r.startedAt)}" + (r.endedAt?.let { " → ${Fmt.clock(it)}" } ?: ""),
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 4.dp),
        )
        Text(label, style = PxText.Label.copy(color = color), modifier = Modifier.padding(top = 6.dp))
        val lines = listOf(
            "Distance" to Fmt.km(r.distM),
            "Temps" to Fmt.duration(r.elapsedS),
            "Moyenne" to Fmt.speedUnit(r.avgMovingKmh),
            "D+" to Fmt.meters(r.gainM),
            "Pauses" to "${Fmt.duration(r.pauseS)} (${r.pauseCount})",
            "Messages" to Fmt.int(r.messagesCount.toDouble()),
            "Points GPS" to Fmt.int(r.pointsRecorded.toDouble()),
        )
        lines.forEach { (k, v) ->
            Row(Modifier.fillMaxWidth().padding(top = 2.dp)) {
                Text(k, style = PxText.Body, modifier = Modifier.weight(1f))
                Text(v, style = PxText.Body.copy(color = Px.White))
            }
        }
        if (r.status == "finished" && r.arrived) {
            Text("Arrivée atteinte ✓", style = PxText.BodyS.copy(color = Px.Green), modifier = Modifier.padding(top = 4.dp))
        }
        Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (r.shareUrl.isNotBlank()) {
                PixelButton(
                    if (r.status == "live") "PARTAGER LE DIRECT" else "PARTAGER LE LIEN",
                    onShare,
                    modifier = Modifier.weight(1f),
                )
            }
            if (!item.isActive) {
                PixelButton("EFFACER", onDelete, color = Px.Night2, textColor = Px.Light, modifier = Modifier.weight(1f))
            }
        }
    }
}
