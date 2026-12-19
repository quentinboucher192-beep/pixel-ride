package fr.pixelride.app.ui.screens

import android.app.Application
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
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
import fr.pixelride.app.util.openUrl
import fr.pixelride.app.util.shareLiveLink
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.model.Sport
import fr.pixelride.core.model.ServerSession
import fr.pixelride.core.model.StravaStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Page d'import des activités de Garmin Connect (fichier GPX). */
const val GARMIN_IMPORT_URL = "https://connect.garmin.com/modern/import-data"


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

    // --- Sorties du serveur : état Strava, envoi, GPX pour Garmin Connect ---

    data class ServerUi(
        val sessions: List<ServerSession>? = null,
        val strava: StravaStatus? = null,
        val loading: Boolean = false,
        val error: String? = null,
        /** Sortie dont une action est en cours (envoi Strava, GPX). */
        val busyId: String? = null,
        val info: String? = null,
        /** Le message d'info concerne un GPX enregistré (bouton vers Garmin Connect). */
        val gpxSaved: Boolean = false,
    )

    private val serverMutable = MutableStateFlow(ServerUi())
    val server: StateFlow<ServerUi> = serverMutable.asStateFlow()

    fun refreshServer(quiet: Boolean = false) {
        if (serverMutable.value.loading) return
        if (!quiet) serverMutable.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                serverMutable.update { it.copy(loading = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                val sessions = api.serverSessions()
                val strava = runCatching { api.stravaStatus() }.getOrNull()
                serverMutable.update { it.copy(sessions = sessions, strava = strava ?: it.strava, loading = false, error = null) }
            } catch (e: ApiException) {
                serverMutable.update { it.copy(loading = false, error = if (quiet) it.error else e.userMessage) }
            }
        }
    }

    fun sendToStrava(id: String) {
        if (serverMutable.value.busyId != null) return
        serverMutable.update { it.copy(busyId = id, error = null, info = null, gpxSaved = false) }
        viewModelScope.launch {
            try {
                val st = container.api()?.sendToStrava(id)
                serverMutable.update { u ->
                    u.copy(
                        busyId = null,
                        info = "Envoi sur Strava lancé.",
                        sessions = u.sessions?.map { if (it.id == id && st != null) it.copy(strava = st) else it },
                    )
                }
            } catch (e: ApiException) {
                serverMutable.update { it.copy(busyId = null, error = "Strava : ${e.userMessage}") }
            }
        }
    }

    /** Télécharge le GPX de la sortie et l'écrit dans le fichier choisi par l'utilisateur. */
    fun saveGpx(id: String, uri: Uri) {
        serverMutable.update { it.copy(busyId = id, error = null, info = null, gpxSaved = false) }
        viewModelScope.launch {
            try {
                val api = container.api() ?: throw IllegalStateException("Serveur non configuré.")
                val gpx = api.sessionGpx(id)
                withContext(Dispatchers.IO) {
                    getApplication<Application>().contentResolver.openOutputStream(uri, "wt")?.use { it.write(gpx.toByteArray()) }
                        ?: throw IllegalStateException("Fichier impossible à écrire.")
                }
                serverMutable.update {
                    it.copy(busyId = null, gpxSaved = true, info = "GPX enregistré. Importez-le sur connect.garmin.com → Importer des données.")
                }
            } catch (e: ApiException) {
                serverMutable.update { it.copy(busyId = null, error = "GPX : ${e.userMessage}") }
            } catch (e: Exception) {
                serverMutable.update { it.copy(busyId = null, error = "GPX : ${e.message ?: "enregistrement impossible"}") }
            }
        }
    }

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

    val server by vm.server.collectAsStateWithLifecycle()
    LifecycleResumeEffect(Unit) {
        vm.refreshServer()
        onPauseOrDispose { }
    }
    // Envoi Strava en cours : on suit son avancement.
    val sending = server.sessions?.any { it.strava.inProgress } == true
    LaunchedEffect(sending) {
        while (sending) {
            delay(5_000)
            vm.refreshServer(quiet = true)
        }
    }
    var gpxFor by remember { mutableStateOf<String?>(null) }
    val gpxLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/gpx+xml")) { uri ->
        val id = gpxFor
        gpxFor = null
        if (uri != null && id != null) vm.saveGpx(id, uri)
    }

    Column(Modifier.fillMaxSize()) {
        PixelTopBar(title = "HISTORIQUE", onBack = onBack)
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "server-head") {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("SORTIES DU SERVEUR", style = PxText.TitleS.copy(color = Px.Orange))
                    Text(
                        "Vraies sorties et simulations terminées : activité Strava, et GPX à importer dans Garmin Connect.",
                        style = PxText.BodyS,
                    )
                    server.error?.let { Text(it, style = PxText.Body.copy(color = Px.Red)) }
                    server.info?.let { Text(it, style = PxText.Body.copy(color = Px.Green)) }
                    if (server.gpxSaved) {
                        PixelButton(
                            "OUVRIR GARMIN CONNECT (IMPORT)",
                            { openUrl(context, GARMIN_IMPORT_URL) },
                            color = Px.Blue,
                            textColor = Px.White,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    if (server.strava?.canUpload != true && server.sessions != null) {
                        Text("Strava non relié : RÉGLAGES → STRAVA.", style = PxText.BodyS)
                    }
                    PixelButton(
                        if (server.loading) "CHARGEMENT…" else "ACTUALISER",
                        { vm.refreshServer() },
                        enabled = !server.loading,
                        color = Px.Night2,
                        textColor = Px.Light,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
            val remote = server.sessions
            if (remote != null && remote.isEmpty()) {
                item(key = "server-empty") { Text("Aucune sortie terminée sur le serveur.", style = PxText.Body) }
            }
            items(remote.orEmpty(), key = { "s-" + it.id }) { s ->
                ServerSessionCard(
                    s,
                    canUpload = server.strava?.canUpload == true,
                    busy = server.busyId == s.id,
                    onStrava = { vm.sendToStrava(s.id) },
                    onOpenStrava = { url -> openUrl(context, url) },
                    onGpx = {
                        gpxFor = s.id
                        runCatching { gpxLauncher.launch(gpxFileName(s)) }
                    },
                )
            }
            item(key = "local-head") {
                Text("SUR CE TÉLÉPHONE", style = PxText.TitleS.copy(color = Px.Cyan), modifier = Modifier.padding(top = 8.dp))
            }
            val list = items
            when {
                list == null -> item(key = "local-loading") { Text("Chargement…", style = PxText.Body) }
                list.isEmpty() -> item(key = "local-empty") {
                    Text("Aucune sortie enregistrée sur ce téléphone pour l'instant.", style = PxText.Body)
                }
                else -> items(list, key = { it.ride.sessionId }) { item ->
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

/** Nom proposé pour le fichier GPX : « col-du-test-2026-12-18.gpx ». */
private fun gpxFileName(s: ServerSession): String {
    val base = java.text.Normalizer.normalize(s.routeName, java.text.Normalizer.Form.NFD)
        .replace(Regex("\\p{Mn}+"), "")
        .lowercase()
        .replace(Regex("[^a-z0-9]+"), "-")
        .trim('-')
        .ifBlank { "sortie" }
        .take(40)
    val day = java.time.Instant.ofEpochMilli(s.startedAt).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
    return "$base-$day${if (s.isSimulation) "-simulation" else ""}.gpx"
}

@Composable
private fun ServerSessionCard(
    s: ServerSession,
    canUpload: Boolean,
    busy: Boolean,
    onStrava: () -> Unit,
    onOpenStrava: (String) -> Unit,
    onGpx: () -> Unit,
) {
    val finished = s.status == "finished"
    PixelPanel(Modifier.fillMaxWidth(), border = if (s.isSimulation) Px.Yellow else Px.Green) {
        Text(s.routeName, style = PxText.Title, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(
            "${Fmt.date(s.startedAt)} · ${Fmt.clock(s.startedAt)}" + (s.endedAt?.let { " → ${Fmt.clock(it)}" } ?: ""),
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 4.dp),
        )
        val kind = Sport.of(s.sport).label + " · " + if (s.isSimulation) "SIMULATION ×${s.simFactor?.toInt()}" else "VRAIE SORTIE"
        Text(
            kind + if (!finished) " · INTERROMPUE" else "",
            style = PxText.Label.copy(color = if (s.isSimulation) Px.Yellow else Px.Green),
            modifier = Modifier.padding(top = 6.dp),
        )
        Text(
            "${Fmt.km(s.distM)} · ${Fmt.duration(s.movingS)} · D+ ${Fmt.meters(s.gainM)}" + if (s.arrived) " · arrivée ✓" else "",
            style = PxText.Body.copy(color = Px.White),
            modifier = Modifier.padding(top = 4.dp),
        )
        val st = s.strava
        val (stravaText, stravaColor) = when {
            st.status == "done" -> "✓ Sur Strava" to Px.Green
            st.status == "duplicate" -> "✓ Déjà sur Strava" to Px.Green
            st.inProgress -> "Strava : envoi en cours…" + (st.error?.let { " ($it)" } ?: "") to Px.Orange
            st.status == "error" -> "Strava : échec — ${st.error ?: "erreur inconnue"}" to Px.Red
            else -> null to Px.Grey
        }
        stravaText?.let { Text(it, style = PxText.Body.copy(color = stravaColor), modifier = Modifier.padding(top = 4.dp)) }
        Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val url = st.url
            if (st.sent && url != null) {
                PixelButton("VOIR SUR STRAVA", { onOpenStrava(url) }, color = Px.Orange, modifier = Modifier.weight(1f))
            } else if (finished && canUpload && !st.inProgress && !st.sent && (!s.isSimulation || Sport.of(s.sport).stravaSim)) {
                PixelButton(
                    if (busy) "ENVOI…" else if (st.status == "error") "RÉESSAYER STRAVA" else "ENVOYER SUR STRAVA",
                    onStrava,
                    enabled = !busy,
                    color = Px.Orange,
                    modifier = Modifier.weight(1f),
                )
            }
            PixelButton(if (busy) "…" else "GPX", onGpx, enabled = !busy, color = Px.Blue, textColor = Px.White, modifier = Modifier.weight(1f))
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
