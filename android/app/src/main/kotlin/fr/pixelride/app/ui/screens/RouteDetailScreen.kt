package fr.pixelride.app.ui.screens

import android.app.Application
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.recording.RecordingController
import fr.pixelride.app.ui.components.Banner
import fr.pixelride.app.ui.components.ElevationProfile
import fr.pixelride.app.ui.components.MapContent
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelDialog
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTopBar
import fr.pixelride.app.ui.components.RouteMap
import fr.pixelride.app.ui.components.StatTile
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.app.util.Perms
import fr.pixelride.app.util.openUrl
import fr.pixelride.app.util.shareLiveLink
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.api.CreateSessionResult
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.model.Sport
import fr.pixelride.core.format.Labels
import fr.pixelride.core.model.RouteDetail
import fr.pixelride.core.model.SessionInfo
import fr.pixelride.core.model.SimulationResponse
import fr.pixelride.core.model.StravaStatus
import fr.pixelride.core.profile.RouteProfile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Parcours prêt à afficher (profil décodé, tracé simplifié). */
data class LoadedRoute(
    val detail: RouteDetail,
    val profile: RouteProfile,
    val path: List<Pair<Double, Double>>,
    val savedAt: Long,
)

suspend fun decodeRoute(detail: RouteDetail, savedAt: Long): LoadedRoute = withContext(Dispatchers.Default) {
    val profile = RouteProfile.decode(detail.profile)
    LoadedRoute(detail, profile, profile.simplifiedPath(), savedAt)
}

class RouteDetailViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    data class Started(val routeName: String, val shareUrl: String)

    data class UiState(
        val route: LoadedRoute? = null,
        val loading: Boolean = true,
        val offline: Boolean = false,
        val error: String? = null,
        val starting: Boolean = false,
        /** 409 : une session est déjà en cours sur un autre parcours. */
        val conflict: CreateSessionResult.Conflict? = null,
        val started: Started? = null,
    )

    private val mutable = MutableStateFlow(UiState())
    val ui: StateFlow<UiState> = mutable.asStateFlow()
    private var routeId: String? = null

    fun load(id: String) {
        if (routeId == id) return
        routeId = id
        viewModelScope.launch {
            container.routes.cachedDetail(id)?.let { cache ->
                val loaded = decodeRoute(cache.detail, cache.savedAt)
                mutable.update { it.copy(route = loaded, loading = false) }
            }
            val api = container.api() ?: return@launch
            try {
                val fresh = container.routes.refreshDetail(api, id)
                val loaded = decodeRoute(fresh.detail, fresh.savedAt)
                mutable.update { it.copy(route = loaded, loading = false, offline = false, error = null) }
            } catch (e: ApiException) {
                mutable.update { it.copy(loading = false, offline = it.route != null, error = e.userMessage) }
            } catch (e: IllegalArgumentException) {
                mutable.update { it.copy(loading = false, error = "Profil du parcours illisible.") }
            }
        }
    }

    suspend fun batteryPromptShown(): Boolean = container.settings.current().batteryPromptShown

    fun markBatteryPromptShown() {
        viewModelScope.launch { container.settings.setBatteryPromptShown() }
    }

    fun setError(message: String) = mutable.update { it.copy(error = message) }

    /** « ● ENREGISTRER » : crée la session (ou récupère celle déjà en cours sur ce parcours). */
    fun start() {
        val id = routeId ?: return
        if (mutable.value.starting) return
        mutable.update { it.copy(starting = true, error = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                mutable.update { it.copy(starting = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                when (val r = api.createSession(id)) {
                    is CreateSessionResult.Started -> begin(r.response.session, r.response.shareUrl)
                    is CreateSessionResult.Conflict -> mutable.update { it.copy(starting = false, conflict = r) }
                }
            } catch (e: ApiException) {
                mutable.update { it.copy(starting = false, error = "Impossible de démarrer : ${e.userMessage}") }
            }
        }
    }

    private suspend fun begin(session: SessionInfo, shareUrl: String) {
        RecordingController.begin(getApplication(), container, session, shareUrl)
        mutable.update { it.copy(starting = false, conflict = null, started = Started(session.routeName, shareUrl)) }
    }

    /** 409 → reprendre la session déjà en cours (sur l'autre parcours). */
    fun resumeConflict() {
        val conflict = mutable.value.conflict ?: return
        mutable.update { it.copy(starting = true) }
        viewModelScope.launch {
            try {
                val api = container.api() ?: return@launch
                val current = api.currentSession()
                val session = current.session ?: conflict.session
                if (session == null || !session.isOpen) {
                    mutable.update { it.copy(starting = false, conflict = null, error = "Cette session n'est plus en cours : réessayez.") }
                } else {
                    begin(session, current.shareUrl.orEmpty())
                }
            } catch (e: ApiException) {
                mutable.update { it.copy(starting = false, error = e.userMessage) }
            }
        }
    }

    /** 409 → arrêter la session en cours puis démarrer ce parcours. */
    fun stopConflictAndStart() {
        val other = mutable.value.conflict?.session ?: return
        mutable.update { it.copy(starting = true, conflict = null) }
        viewModelScope.launch {
            val local = container.settings.current().activeRecording
            if (local?.sessionId == other.id) {
                mutable.update {
                    it.copy(starting = false, error = "Cette sortie est enregistrée par ce téléphone : arrêtez-la depuis l'écran d'enregistrement.")
                }
                return@launch
            }
            try {
                container.api()?.stop(other.id)
            } catch (e: ApiException) {
                val gone = e is ApiException.Http && (e.code == 404 || e.code == 409)
                if (!gone) {
                    mutable.update { it.copy(starting = false, error = "Arrêt impossible : ${e.userMessage}") }
                    return@launch
                }
            }
            mutable.update { it.copy(starting = false) }
            start()
        }
    }

    fun dismissConflict() = mutable.update { it.copy(conflict = null) }

    // --- Simulation lancée depuis le téléphone ---

    data class SimUi(
        /** Simulation en cours (sur ce parcours ou un autre), null sinon. */
        val current: SimulationResponse? = null,
        val strava: StravaStatus? = null,
        val busy: Boolean = false,
        val error: String? = null,
        val info: String? = null,
    )

    private val simMutable = MutableStateFlow(SimUi())
    val sim: StateFlow<SimUi> = simMutable.asStateFlow()

    /** Relit la simulation en cours (et l'état Strava) ; signale la fin d'une simulation suivie. */
    fun refreshSim(withStrava: Boolean = false) {
        viewModelScope.launch {
            val api = container.api() ?: return@launch
            try {
                val r = api.simulation()
                val was = simMutable.value.current?.session
                val now = r.takeIf { it.session != null }
                val ended = was != null && (now == null || now.session?.id != was.id)
                simMutable.update {
                    it.copy(
                        current = now,
                        info = if (ended) "Simulation terminée : elle est dans les replays. État Strava et GPX : HISTORIQUE." else it.info,
                    )
                }
            } catch (e: ApiException) {
                // Silencieux : on réessaiera au prochain passage.
            }
            if (withStrava) {
                runCatching { api.stravaStatus() }.getOrNull()?.let { st -> simMutable.update { it.copy(strava = st) } }
            }
        }
    }

    fun startSim(factor: Int, kmh: Double, strava: Boolean?) {
        val id = routeId ?: return
        if (simMutable.value.busy) return
        simMutable.update { it.copy(busy = true, error = null, info = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                simMutable.update { it.copy(busy = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                val r = api.simulate(id, factor, kmh, strava)
                simMutable.update { it.copy(busy = false, current = r, info = "Simulation lancée : ouvrez le site pour la voir.") }
                refreshSim()
            } catch (e: ApiException) {
                simMutable.update { it.copy(busy = false, error = "Lancement impossible : ${e.userMessage}") }
            }
        }
    }

    fun stopSim() {
        if (simMutable.value.busy) return
        simMutable.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            try {
                container.api()?.stopSimulation()
                simMutable.update { it.copy(busy = false, current = null, info = "Simulation arrêtée : elle est dans les replays.") }
            } catch (e: ApiException) {
                simMutable.update { it.copy(busy = false, error = "Arrêt impossible : ${e.userMessage}") }
            }
        }
    }

    fun consumeStarted() = mutable.update { it.copy(started = null) }
}

@Composable
fun RouteDetailScreen(routeId: String, onBack: () -> Unit, onRecordingStarted: () -> Unit) {
    val vm: RouteDetailViewModel = viewModel(key = "route-$routeId")
    LaunchedEffect(routeId) { vm.load(routeId) }
    val ui by vm.ui.collectAsStateWithLifecycle()
    val sim by vm.sim.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()

    // Simulation : état relu à l'affichage, puis toutes les 4 s tant qu'elle tourne.
    LifecycleResumeEffect(routeId) {
        vm.refreshSim(withStrava = true)
        onPauseOrDispose { }
    }
    val simRunning = sim.current?.session != null
    LaunchedEffect(simRunning) {
        while (simRunning) {
            delay(4_000)
            vm.refreshSim()
        }
    }

    // Enchaînement : permissions → exemption batterie (une fois) → création de la session.
    val batteryLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { vm.start() }
    fun afterPermissions() {
        if (!Perms.hasFineLocation(context)) {
            vm.setError("La position précise est nécessaire pour enregistrer : autorisez-la dans les réglages d'Android.")
            return
        }
        scope.launch {
            if (!Perms.isIgnoringBatteryOptimizations(context) && !vm.batteryPromptShown()) {
                vm.markBatteryPromptShown()
                val launched = runCatching { batteryLauncher.launch(Perms.batteryOptimizationIntent(context)) }.isSuccess
                if (!launched) vm.start()
            } else {
                vm.start()
            }
        }
    }
    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        afterPermissions()
    }
    val onRecord = {
        val missing = Perms.missingForRecording(context)
        if (missing.isNotEmpty()) permissionLauncher.launch(missing.toTypedArray()) else afterPermissions()
    }

    LaunchedEffect(ui.started) {
        val started = ui.started ?: return@LaunchedEffect
        vm.consumeStarted()
        onRecordingStarted()
        // Partage immédiat du lien avec les amis.
        runCatching { shareLiveLink(context, started.routeName, started.shareUrl) }
    }

    ui.conflict?.let { conflict ->
        PixelDialog(
            title = "DÉJÀ EN ROUTE",
            text = conflict.message + (conflict.session?.let { "\n« ${it.routeName} », démarrée à ${Fmt.clock(it.startedAt)}." } ?: ""),
            confirmText = "REPRENDRE CETTE SORTIE",
            onConfirm = vm::resumeConflict,
            onDismiss = vm::dismissConflict,
            confirmColor = Px.Green,
            extra = {
                PixelButton(
                    "L'ARRÊTER ET DÉMARRER CE PARCOURS",
                    vm::stopConflictAndStart,
                    color = Px.Red,
                    textColor = Px.White,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
        )
    }

    val route = ui.route
    Column(Modifier.fillMaxSize()) {
        PixelTopBar(title = route?.detail?.route?.name ?: "PARCOURS", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            ui.error?.let { Banner(it, color = if (ui.offline) Px.Orange else Px.Red) }
            if (route == null) {
                Text(if (ui.loading) "CHARGEMENT…" else "Parcours indisponible hors ligne.", style = PxText.Body)
            } else {
                RouteContent(route)
                AnnouncePanel(routeId)
                SimulationPanel(
                    routeId = routeId,
                    routeDistM = route.profile.totalDist,
                    sport = Sport.of(route.detail.route.sport),
                    current = sim.current,
                    strava = sim.strava,
                    busy = sim.busy,
                    error = sim.error,
                    info = sim.info,
                    onStart = vm::startSim,
                    onStop = vm::stopSim,
                    onOpenLive = { url -> openUrl(context, url) },
                )
            }
        }
        Box(
            Modifier
                .fillMaxWidth()
                .background(Px.Night1)
                .padding(12.dp),
        ) {
            PixelButton(
                text = if (ui.starting) "DÉMARRAGE…" else "● ENREGISTRER",
                onClick = onRecord,
                enabled = route != null && !ui.starting,
                color = Px.Red,
                textColor = Px.White,
                big = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun RouteContent(route: LoadedRoute) {
    val summary = route.detail.route
    val color = Px.parse(summary.color)
    val mapContent = remember(route) { MapContent(route.path, color, route.detail.checkpoints) }
    RouteMap(
        content = mapContent,
        modifier = Modifier
            .fillMaxWidth()
            .height(260.dp),
    )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        StatTile("DISTANCE", Fmt.km(route.profile.totalDist), Modifier.weight(1f), accent = Px.Cyan)
        StatTile("D+", Fmt.meters(route.profile.totalGain), Modifier.weight(1f), accent = Px.Pink)
        StatTile("D−", Fmt.meters(route.profile.totalLoss), Modifier.weight(1f), accent = Px.Teal)
    }
    Text(
        "${Sport.of(summary.sport).label} · difficulté ${Labels.stars(summary.stars)} · altitude ${Fmt.meters(route.profile.minEle)} → ${Fmt.meters(route.profile.maxEle)}",
        style = PxText.Body.copy(color = Px.Yellow),
    )
    if (summary.description.isNotBlank()) Text(summary.description, style = PxText.Body)
    ElevationProfile(
        profile = route.profile,
        segments = route.detail.segments,
        checkpoints = route.detail.checkpoints,
        color = color,
        modifier = Modifier
            .fillMaxWidth()
            .height(160.dp),
    )
    if (route.detail.checkpoints.isNotEmpty()) {
        PixelPanel(Modifier.fillMaxWidth()) {
            Text("CHECKPOINTS", style = PxText.TitleS.copy(color = Px.Yellow))
            route.detail.checkpoints.sortedBy { it.distM }.forEach { cp ->
                Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.Top) {
                    Text(
                        Labels.checkpointSymbol(cp.kind),
                        style = PxText.Body.copy(color = Px.Yellow),
                        modifier = Modifier.size(width = 24.dp, height = 24.dp),
                    )
                    Column(Modifier.weight(1f)) {
                        Text(cp.name, style = PxText.Body.copy(color = Px.White))
                        val gain = route.profile.gainBetween(0.0, cp.distM)
                        Text(
                            "km ${Fmt.dec1(cp.distM / 1000)} · ${Labels.checkpointKind(cp.kind)} · D+ ${Fmt.meters(gain)} depuis le départ" +
                                if (cp.note.isNotBlank()) "\n${cp.note}" else "",
                            style = PxText.BodyS,
                        )
                    }
                }
            }
        }
    }
    if (route.detail.segments.isNotEmpty()) {
        PixelPanel(Modifier.fillMaxWidth()) {
            Text("SEGMENTS", style = PxText.TitleS.copy(color = Px.Pink))
            route.detail.segments.sortedBy { it.startM }.forEach { s ->
                Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.Top) {
                    Box(
                        Modifier
                            .padding(top = 6.dp, end = 8.dp)
                            .size(12.dp)
                            .background(Px.parse(s.color, if (s.kind == "boss") Px.Red else Px.Purple)),
                    )
                    Column(Modifier.weight(1f)) {
                        Text("${s.name}${if (s.kind == "boss") " ☠" else ""}", style = PxText.Body.copy(color = Px.White))
                        Text(
                            "${Labels.segmentKind(s.kind)} · km ${Fmt.dec1(s.startM / 1000)} → ${Fmt.dec1(s.endM / 1000)} · " +
                                "${Fmt.km(s.endM - s.startM)} · ${Fmt.grade(s.avgGrade)} moy. · max ${Fmt.grade(s.maxGrade)} · D+ ${Fmt.meters(s.gainM)}",
                            style = PxText.BodyS,
                        )
                    }
                }
            }
        }
    }
    Text("Carte : © les contributeurs d'OpenStreetMap", style = PxText.BodyS)
}
