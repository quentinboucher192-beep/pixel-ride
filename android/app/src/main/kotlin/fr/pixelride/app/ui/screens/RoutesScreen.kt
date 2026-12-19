package fr.pixelride.app.ui.screens

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.recording.RecordingController
import fr.pixelride.app.ui.components.Banner
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelLink
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTopBar
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.model.Sport
import fr.pixelride.core.format.Labels
import fr.pixelride.core.model.CurrentSessionResponse
import fr.pixelride.core.model.RouteSummary
import fr.pixelride.core.recording.ActiveRecording
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

class RoutesViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    data class UiState(
        val routes: List<RouteSummary> = emptyList(),
        val loading: Boolean = false,
        /** Heure de la copie locale affichée quand le serveur est injoignable. */
        val cachedAt: Long? = null,
        val error: String? = null,
        /** Session ouverte sur le serveur mais inconnue de l'appli (réinstallation, données effacées…). */
        val remoteSession: CurrentSessionResponse? = null,
        val busy: Boolean = false,
    )

    private val mutable = MutableStateFlow(UiState())
    val ui: StateFlow<UiState> = mutable.asStateFlow()

    val active: StateFlow<ActiveRecording?> = container.settings.settings
        .map { it.activeRecording }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    init {
        viewModelScope.launch {
            container.routes.cachedList()?.let { cache ->
                mutable.update { if (it.routes.isEmpty()) it.copy(routes = cache.routes, cachedAt = cache.savedAt) else it }
            }
        }
        refresh()
    }

    fun refresh() {
        if (mutable.value.loading) return
        mutable.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                mutable.update { it.copy(loading = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                val cache = container.routes.refreshList(api)
                mutable.update { it.copy(routes = cache.routes, cachedAt = null, loading = false) }
                // Copie locale des détails pour pouvoir rouler sans réseau.
                launch { container.routes.prefetchDetails(api, cache.routes) }
            } catch (e: ApiException) {
                val cached = container.routes.cachedList()
                mutable.update {
                    it.copy(
                        loading = false,
                        error = e.userMessage,
                        routes = if (it.routes.isEmpty()) cached?.routes.orEmpty() else it.routes,
                        cachedAt = cached?.savedAt,
                    )
                }
            }
            // À l'ouverture : une session en cours côté serveur peut être reprise.
            if (container.settings.current().activeRecording == null) {
                val current = runCatching { api.currentSession() }.getOrNull()
                mutable.update { it.copy(remoteSession = current?.takeIf { c -> c.session?.isOpen == true }) }
            } else {
                mutable.update { it.copy(remoteSession = null) }
            }
        }
    }

    fun resumeRemote(onStarted: () -> Unit) {
        val current = mutable.value.remoteSession ?: return
        val session = current.session ?: return
        viewModelScope.launch {
            RecordingController.begin(getApplication(), container, session, current.shareUrl.orEmpty())
            mutable.update { it.copy(remoteSession = null) }
            onStarted()
        }
    }

    fun stopRemote() {
        val session = mutable.value.remoteSession?.session ?: return
        mutable.update { it.copy(busy = true) }
        viewModelScope.launch {
            val api = container.api()
            try {
                api?.stop(session.id)
                mutable.update { it.copy(remoteSession = null, busy = false) }
            } catch (e: ApiException) {
                val gone = e is ApiException.Http && (e.code == 404 || e.code == 409)
                mutable.update { it.copy(busy = false, remoteSession = if (gone) null else it.remoteSession, error = if (gone) null else e.userMessage) }
            }
        }
    }
}

@Composable
fun RoutesScreen(
    onOpenRoute: (String) -> Unit,
    onOpenRecording: () -> Unit,
    onOpenHistory: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    val vm: RoutesViewModel = viewModel()
    val ui by vm.ui.collectAsStateWithLifecycle()
    val active by vm.active.collectAsStateWithLifecycle()

    Column(Modifier.fillMaxSize()) {
        PixelTopBar(title = "PARCOURS") {
            PixelLink("HISTO", onOpenHistory)
            PixelLink("RÉGLAGES", onOpenSettings)
        }
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            item {
                UpdateBanner(onOpenSettings)
            }
            item {
                AlertsPanel(full = false)
            }
            item {
                Text("CHOISIS TON NIVEAU", style = PxText.TitleS.copy(color = Px.Cyan))
            }
            active?.let { rec ->
                item {
                    Banner(
                        text = if (rec.stopRequested) "Fin de « ${rec.routeName} » : envoi en attente" else "● SORTIE EN COURS : ${rec.routeName}",
                        color = Px.Green,
                        action = { PixelButton("OUVRIR", onOpenRecording, color = Px.Green) },
                    )
                }
            }
            ui.remoteSession?.session?.let { session ->
                item {
                    PixelPanel(Modifier.fillMaxWidth(), border = Px.Orange) {
                        Text("SORTIE EN COURS SUR LE SERVEUR", style = PxText.TitleS.copy(color = Px.Orange))
                        Text(
                            "« ${session.routeName} », démarrée à ${Fmt.clock(session.startedAt)}. Reprendre l'enregistrement sur ce téléphone ?",
                            style = PxText.Body,
                            modifier = Modifier.padding(vertical = 8.dp),
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            PixelButton("REPRENDRE", { vm.resumeRemote(onOpenRecording) }, color = Px.Green, enabled = !ui.busy, modifier = Modifier.weight(1f))
                            PixelButton("ARRÊTER", vm::stopRemote, color = Px.Red, textColor = Px.White, enabled = !ui.busy, modifier = Modifier.weight(1f))
                        }
                    }
                }
            }
            ui.error?.let { err ->
                item {
                    val cached = ui.cachedAt?.let { " — liste enregistrée le ${Fmt.date(it)} à ${Fmt.clock(it)}" } ?: ""
                    Banner("HORS LIGNE : $err$cached", color = Px.Orange)
                }
            }
            if (ui.routes.isEmpty() && !ui.loading) {
                item {
                    Text(
                        if (ui.error == null) "Aucun parcours sur le serveur. Importez un GPX depuis l'administration du site." else "Aucun parcours en mémoire.",
                        style = PxText.Body,
                    )
                }
            }
            items(ui.routes, key = { it.id }) { route ->
                RouteCard(route) { onOpenRoute(route.id) }
            }
            item {
                PixelButton(
                    text = if (ui.loading) "CHARGEMENT…" else "ACTUALISER",
                    onClick = vm::refresh,
                    enabled = !ui.loading,
                    color = Px.Night2,
                    textColor = Px.Light,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun RouteCard(route: RouteSummary, onClick: () -> Unit) {
    val color = Px.parse(route.color)
    PixelPanel(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        padding = 0.dp,
    ) {
        // La bande de couleur suit la hauteur de la carte (titre sur une ou deux lignes).
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .width(10.dp)
                    .fillMaxHeight()
                    .background(color),
            )
            Column(
                Modifier
                    .weight(1f)
                    .padding(12.dp),
            ) {
                Text(route.name, style = PxText.Title, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.height(6.dp))
                Text(
                    "${Sport.of(route.sport).label} · ${Fmt.km(route.distanceM)} · D+ ${Fmt.meters(route.gainM)}",
                    style = PxText.Body,
                )
                Text(Labels.stars(route.stars), style = PxText.Body.copy(color = Px.Yellow))
            }
            Text("▶", style = PxText.Title.copy(color = color), modifier = Modifier.padding(end = 12.dp))
        }
    }
}

