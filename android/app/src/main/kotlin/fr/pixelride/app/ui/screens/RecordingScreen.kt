package fr.pixelride.app.ui.screens

import android.Manifest
import android.app.Application
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.data.db.MessageEntity
import fr.pixelride.app.data.db.ReplyEntity
import fr.pixelride.app.notify.Notifier
import fr.pixelride.app.recording.RecordingController
import fr.pixelride.app.recording.RecordingPhase
import fr.pixelride.app.recording.RecordingUiState
import fr.pixelride.app.ui.components.Banner
import fr.pixelride.app.ui.components.ElevationProfile
import fr.pixelride.app.ui.components.HoldButton
import fr.pixelride.app.ui.components.MapContent
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelDialog
import fr.pixelride.app.ui.components.PixelLink
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelProgress
import fr.pixelride.app.ui.components.PixelTextField
import fr.pixelride.app.ui.components.PixelTopBar
import fr.pixelride.app.ui.components.RouteMap
import fr.pixelride.app.ui.components.StatTile
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.app.util.Perms
import fr.pixelride.app.util.shareLiveLink
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.model.Sport
import fr.pixelride.core.format.Labels
import fr.pixelride.core.messages.QuickReplies
import fr.pixelride.core.model.ApiLimits
import fr.pixelride.core.model.SessionSummary
import fr.pixelride.core.recording.ActiveRecording
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

@OptIn(ExperimentalCoroutinesApi::class)
class RecordingViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    val state: StateFlow<RecordingUiState> = container.recordingState.state

    /** Sortie affichée : celle en cours, ou celle qui vient de se terminer. */
    val ride: StateFlow<ActiveRecording?> = combine(
        container.settings.settings.map { it.activeRecording },
        container.recordingState.state.map { it.active },
    ) { persisted, live -> persisted ?: live }
        .distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, null)

    val messages: StateFlow<List<MessageEntity>> = ride
        .map { it?.sessionId }
        .distinctUntilChanged()
        .flatMapLatest { sid -> if (sid == null) flowOf(emptyList()) else container.db.messageDao().observeForSession(sid) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    val pendingReplies: StateFlow<List<ReplyEntity>> = ride
        .map { it?.sessionId }
        .distinctUntilChanged()
        .flatMapLatest { sid -> if (sid == null) flowOf(emptyList()) else container.db.messageDao().observeReplies(sid) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    val route = MutableStateFlow<LoadedRoute?>(null)
    private var routeId: String? = null

    init {
        viewModelScope.launch {
            ride.collect { rec ->
                if (rec != null && rec.routeId != routeId) {
                    routeId = rec.routeId
                    loadRoute(rec.routeId)
                }
            }
        }
    }

    private suspend fun loadRoute(id: String) {
        val cached = container.routes.cachedDetail(id)
        if (cached != null) {
            route.value = runCatching { decodeRoute(cached.detail, cached.savedAt) }.getOrNull()
            return
        }
        val api = container.api() ?: return
        runCatching { container.routes.refreshDetail(api, id) }.getOrNull()?.let { fresh ->
            route.value = runCatching { decodeRoute(fresh.detail, fresh.savedAt) }.getOrNull()
        }
    }

    fun pause() = RecordingController.pause(getApplication())

    fun resume() = RecordingController.resume(getApplication())

    fun stop() = RecordingController.stop(getApplication())

    fun reply(text: String) {
        val sid = ride.value?.sessionId ?: return
        val clean = QuickReplies.sanitize(text) ?: return
        viewModelScope.launch { container.replies.enqueue(sid, clean) }
    }
}

private fun effectivePhase(state: RecordingUiState, ride: ActiveRecording?): RecordingPhase = when {
    state.phase != RecordingPhase.IDLE && state.phase != RecordingPhase.STARTING -> state.phase
    ride == null -> state.phase
    ride.stopRequested -> RecordingPhase.STOPPING
    ride.manualPause -> RecordingPhase.PAUSED
    else -> RecordingPhase.RECORDING
}

@Composable
fun RecordingScreen(onBack: () -> Unit, onExit: () -> Unit) {
    val vm: RecordingViewModel = viewModel()
    val state by vm.state.collectAsStateWithLifecycle()
    val ride by vm.ride.collectAsStateWithLifecycle()
    val messages by vm.messages.collectAsStateWithLifecycle()
    val pendingReplies by vm.pendingReplies.collectAsStateWithLifecycle()
    val route by vm.route.collectAsStateWithLifecycle()
    val sport = Sport.of(route?.detail?.route?.sport)
    val context = LocalContext.current
    val notifier = remember { (context.applicationContext as PixelRideApp).container.notifier }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1_000)
            now = System.currentTimeMillis()
        }
    }
    var confirmStop by remember { mutableStateOf(false) }
    var follow by remember { mutableStateOf(true) }
    var notifRefresh by remember { mutableLongStateOf(0L) }
    val notifLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { notifRefresh = System.currentTimeMillis() }

    val phase = effectivePhase(state, ride)
    val rec = ride

    if (confirmStop) {
        PixelDialog(
            title = "TERMINER ?",
            text = "Terminer la sortie « ${rec?.routeName.orEmpty()} » ? Les derniers points seront envoyés, puis le direct passera en STAGE CLEAR.",
            confirmText = "TERMINER",
            confirmColor = Px.Red,
            onConfirm = {
                confirmStop = false
                vm.stop()
            },
            onDismiss = { confirmStop = false },
            dismissText = "CONTINUER",
        )
    }

    Column(Modifier.fillMaxSize()) {
        PixelTopBar(title = if (phase == RecordingPhase.FINISHED) "STAGE CLEAR" else "EN DIRECT", onBack = onBack) {
            if (rec != null && rec.shareUrl.isNotBlank()) {
                PixelLink("PARTAGER", { runCatching { shareLiveLink(context, rec.routeName, rec.shareUrl) } })
            }
        }
        if (rec == null && phase == RecordingPhase.IDLE) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text("Aucun enregistrement en cours.", style = PxText.Body)
                PixelButton("RETOUR AUX PARCOURS", onExit, modifier = Modifier.fillMaxWidth())
            }
            return@Column
        }
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(rec?.routeName.orEmpty(), style = PxText.Title.copy(color = Px.Yellow), maxLines = 2, overflow = TextOverflow.Ellipsis)
            when (phase) {
                RecordingPhase.FINISHED -> StageClear(state.summary, sport, onExit)
                RecordingPhase.CLOSED_BY_SERVER -> {
                    Banner(state.notice ?: "La sortie a été terminée côté serveur.", color = Px.Orange)
                    PixelButton("RETOUR AUX PARCOURS", onExit, modifier = Modifier.fillMaxWidth())
                }
                else -> {
                    StatusStrip(state, phase, now)
                    // Relu à chaque réponse du serveur : l'utilisateur a pu couper les notifications entre-temps.
                    val notificationsOk = remember(notifRefresh, state.statsReceivedAt) { notifier.canPost() && notifier.messagesChannelEnabled() }
                    if (!notificationsOk) {
                        Banner(
                            "Notifications bloquées : les messages des amis n'arriveront pas sur la montre.",
                            color = Px.Red,
                            action = {
                                PixelButton("AUTORISER", {
                                    when {
                                        Build.VERSION.SDK_INT >= 33 && !Perms.hasNotifications(context) ->
                                            notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                        notifier.canPost() -> Perms.launch(
                                            context,
                                            Perms.messagesChannelSettingsIntent(context, Notifier.CHANNEL_MESSAGES),
                                            Perms.notificationSettingsIntent(context),
                                        )
                                        else -> Perms.launch(context, Perms.notificationSettingsIntent(context), Perms.appDetailsIntent(context))
                                    }
                                }, color = Px.Red, textColor = Px.White)
                            },
                        )
                    }
                    state.notice?.let { Banner(it, color = Px.Orange) }
                    if (phase == RecordingPhase.STOPPING) {
                        PixelButton("RETOUR AUX PARCOURS", onExit, color = Px.Night2, textColor = Px.Light, modifier = Modifier.fillMaxWidth())
                    }
                    Hud(state, rec, phase, now, sport)
                }
            }
            route?.let { r ->
                val lat = state.lat
                val lon = state.lon
                val riderPos = if (lat != null && lon != null) lat to lon else null
                val mapContent = remember(r, riderPos, follow) {
                    MapContent(r.path, Px.parse(r.detail.route.color), r.detail.checkpoints, riderPos, followRider = follow && riderPos != null)
                }
                Box {
                    RouteMap(
                        content = mapContent,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(240.dp),
                    )
                    PixelLink(
                        if (follow) "SUIVI ✓" else "SUIVRE",
                        { follow = !follow },
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .background(Px.Night1.copy(alpha = 0.85f)),
                    )
                }
                ElevationProfile(
                    profile = r.profile,
                    segments = r.detail.segments,
                    checkpoints = r.detail.checkpoints,
                    riderDistM = state.stats?.distOnRouteM,
                    color = Px.parse(r.detail.route.color),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(120.dp),
                )
            }
            if (rec != null && phase != RecordingPhase.CLOSED_BY_SERVER) {
                MediaPanel(rec, canCapture = phase == RecordingPhase.RECORDING || phase == RecordingPhase.PAUSED || phase == RecordingPhase.STARTING)
            }
            if (rec != null) Messages(messages, pendingReplies, canReply = phase != RecordingPhase.FINISHED && phase != RecordingPhase.CLOSED_BY_SERVER, onReply = vm::reply)
            if (rec != null) AlertsPanel(full = false)
        }
        if (phase == RecordingPhase.RECORDING || phase == RecordingPhase.PAUSED || phase == RecordingPhase.STARTING) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(Px.Night1)
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (phase == RecordingPhase.PAUSED) {
                        PixelButton("▶ REPRENDRE", vm::resume, color = Px.Green, big = true, modifier = Modifier.weight(1f))
                    } else {
                        PixelButton("❚❚ PAUSE", vm::pause, color = Px.Yellow, big = true, modifier = Modifier.weight(1f))
                    }
                    HoldButton("■ STOP", onConfirmed = { confirmStop = true }, modifier = Modifier.weight(1f))
                }
                Text("Maintenez ■ STOP appuyé pour terminer la sortie.", style = PxText.BodyS)
            }
        }
    }
}

@Composable
private fun StatusStrip(state: RecordingUiState, phase: RecordingPhase, now: Long) {
    val upload = state.upload
    val lastError = upload.lastError
    val lastSuccessAt = upload.lastSuccessAt
    val (color, text) = when {
        phase == RecordingPhase.STOPPING -> Px.Orange to "ENVOI DES DERNIERS POINTS…"
        upload.authProblem -> Px.Red to "JETON REFUSÉ : vérifiez-le dans les réglages"
        lastError != null -> {
            val retry = upload.nextRetryAt?.let { " · nouvel essai dans ${Fmt.duration(((it - now) / 1000.0).coerceAtLeast(0.0))}" } ?: ""
            Px.Orange to "HORS LIGNE : $lastError$retry"
        }
        lastSuccessAt != null -> Px.Green to "● DIRECT · envoyé ${Fmt.ago((now - lastSuccessAt) / 1000.0)}"
        else -> Px.Cyan to "CONNEXION AU SERVEUR…"
    }
    Column(
        Modifier
            .fillMaxWidth()
            .border(2.dp, color, RectangleShape)
            .background(color.copy(alpha = 0.12f))
            .padding(8.dp),
    ) {
        Text(text, style = PxText.Body.copy(color = Px.White))
        val details = buildList {
            add(if (state.socketConnected) "messages en direct ✓" else "messages : secours par lots")
            add("${Fmt.int(state.pendingPoints.toDouble())} point(s) en attente")
            if (!state.gpsAvailable) add("GPS indisponible")
            state.accuracyM?.let { add("précision ${Fmt.int(it)} m") }
            if (state.droppedPoints > 0) add("${state.droppedPoints} point(s) refusé(s)")
        }
        Text(details.joinToString(" · "), style = PxText.BodyS)
    }
}

@Composable
private fun Hud(state: RecordingUiState, rec: ActiveRecording?, phase: RecordingPhase, now: Long, sport: Sport) {
    val s = state.stats
    val stale = state.statsReceivedAt?.let { now - it > 60_000 } ?: true
    val speed = if (phase == RecordingPhase.RECORDING) state.gpsSpeedKmh ?: s?.speedKmh else 0.0
    val chronoS = rec?.let { (now - it.startedAt) / 1000.0 } ?: s?.elapsedS ?: 0.0
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        StatTile(
            if (sport.pace) "ALLURE" else "VITESSE",
            speed?.let { if (sport.pace) Fmt.pace(it) else Fmt.speed(it) } ?: "—",
            Modifier.weight(1.3f),
            accent = Px.Cyan,
            sub = if (sport.pace) "min/km" else "km/h",
            valueStyle = PxText.ValueXL,
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            StatTile(if (sport.pace) "ALLURE MOY." else "MOYENNE", s?.let { Fmt.paceOrSpeed(it.avgMovingKmh, sport.pace) } ?: "—", accent = Px.Purple)
            StatTile("CHRONO", Fmt.chrono(chronoS), accent = Px.Yellow)
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        StatTile("DISTANCE", s?.let { Fmt.km(it.distDoneM) } ?: "—", Modifier.weight(1f), accent = Px.Green, sub = s?.let { "reste ${Fmt.km(it.distRemainingM)}" })
        StatTile("D+ RESTANT", s?.let { Fmt.meters(it.gainRemainingM) } ?: "—", Modifier.weight(1f), accent = Px.Pink, sub = s?.let { "fait ${Fmt.meters(it.gainDoneM)}" })
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        StatTile("PENTE", s?.let { Fmt.grade(it.gradePct) } ?: "—", Modifier.weight(1f), accent = Px.Orange)
        StatTile(
            "PAUSES",
            s?.let { Fmt.duration(it.pauseS) } ?: "—",
            Modifier.weight(1f),
            accent = Px.Teal,
            sub = s?.let { "${it.pauseCount} arrêt(s)" + if (it.paused) " · en pause" else "" },
        )
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        StatTile("BATTERIE", (state.battery ?: s?.battery?.toInt())?.let { Fmt.percent(it.toDouble()) } ?: "—", Modifier.weight(1f), accent = Px.Blue)
        StatTile("ARRIVÉE ESTIMÉE", s?.eta?.let { Fmt.clock(it) } ?: "—", Modifier.weight(1f), accent = Px.Yellow)
    }
    if (s != null && stale) {
        Text("Statistiques du serveur reçues ${Fmt.ago((now - (state.statsReceivedAt ?: now)) / 1000.0)}.", style = PxText.BodyS)
    }
    if (s != null && s.offRoute) Banner("HORS PARCOURS : ${Fmt.meters(s.offRouteM)} du tracé", color = Px.Red)
    s?.nextCheckpoint?.let { cp ->
        PixelPanel(Modifier.fillMaxWidth(), border = Px.Yellow, padding = 10.dp) {
            Text("PROCHAIN CHECKPOINT", style = PxText.Label.copy(color = Px.Yellow))
            Text("${Labels.checkpointSymbol(cp.kind)} ${cp.name}", style = PxText.Body.copy(color = Px.White))
            Text(
                "${Fmt.distance(cp.distM)} · D+ ${Fmt.meters(cp.gainM)}" + (cp.eta?.let { " · vers ${Fmt.clock(it)}" } ?: ""),
                style = PxText.BodyS,
            )
        }
    }
    s?.segment?.let { seg ->
        PixelPanel(Modifier.fillMaxWidth(), border = if (seg.kind == "boss") Px.Red else Px.Purple, padding = 10.dp) {
            Text(if (seg.kind == "boss") "BOSS EN COURS" else "SEGMENT EN COURS", style = PxText.Label.copy(color = Px.Pink))
            Text(seg.name, style = PxText.Body.copy(color = Px.White))
            PixelProgress(seg.progress.toFloat(), Modifier.fillMaxWidth().padding(vertical = 4.dp), color = Px.Pink)
            Text(
                "${Fmt.int(seg.progress * 100)} % · reste ${Fmt.distance(seg.remainingM)} · ${Fmt.grade(seg.avgGrade)} moy. · max ${Fmt.grade(seg.maxGrade)} · ${Fmt.chrono(seg.elapsedS)}",
                style = PxText.BodyS,
            )
        }
    }
}

@Composable
private fun StageClear(summary: SessionSummary?, sport: Sport, onExit: () -> Unit) {
    PixelPanel(Modifier.fillMaxWidth(), border = Px.Green) {
        Text("★ STAGE CLEAR ★", style = PxText.TitleL.copy(color = Px.Green))
        if (summary == null) {
            Text("Sortie terminée. Le résumé est visible sur le site.", style = PxText.Body, modifier = Modifier.padding(top = 8.dp))
        } else {
            val lines = listOf(
                "Distance" to Fmt.km(summary.distM),
                "Temps total" to Fmt.duration(summary.elapsedS),
                "En mouvement" to Fmt.duration(summary.movingS),
                "Pauses" to "${Fmt.duration(summary.pauseS)} (${summary.pauseCount})",
                (if (sport.pace) "Allure moyenne" else "Moyenne") to Fmt.paceOrSpeed(summary.avgMovingKmh, sport.pace),
                (if (sport.pace) "Meilleure allure" else "Vitesse max") to Fmt.paceOrSpeed(summary.maxSpeedKmh, sport.pace),
                "D+" to Fmt.meters(summary.gainDoneM),
                "Messages reçus" to Fmt.int(summary.messagesCount.toDouble()),
                "Arrivée" to if (summary.arrived) "atteinte ✓" else "non atteinte",
            )
            lines.forEach { (k, v) ->
                Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                    Text(k, style = PxText.Body, modifier = Modifier.weight(1f))
                    Text(v, style = PxText.Body.copy(color = Px.White))
                }
            }
            summary.segments.forEach { r ->
                Text("${r.name} : ${Fmt.chrono(r.durationS)} à ${Fmt.paceOrSpeed(r.avgSpeedKmh, sport.pace)}", style = PxText.BodyS, modifier = Modifier.padding(top = 4.dp))
            }
        }
    }
    PixelButton("RETOUR AUX PARCOURS", onExit, modifier = Modifier.fillMaxWidth())
}

@Composable
private fun Messages(
    messages: List<MessageEntity>,
    pending: List<ReplyEntity>,
    canReply: Boolean,
    onReply: (String) -> Unit,
) {
    var draft by remember { mutableStateOf("") }
    PixelPanel(Modifier.fillMaxWidth(), border = Px.Pink) {
        Text("MESSAGES DES AMIS", style = PxText.TitleS.copy(color = Px.Pink))
        if (canReply) {
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                QuickReplies.ALL.forEach { reply ->
                    PixelButton(reply, { onReply(reply) }, color = Px.Night2, textColor = Px.White, modifier = Modifier.weight(1f))
                }
            }
            PixelTextField(
                value = draft,
                onValueChange = { if (it.length <= ApiLimits.MAX_MESSAGE_LENGTH) draft = it },
                label = "RÉPONSE (${draft.length}/${ApiLimits.MAX_MESSAGE_LENGTH})",
                modifier = Modifier.padding(top = 8.dp),
                singleLine = false,
            )
            PixelButton(
                "ENVOYER",
                {
                    onReply(draft)
                    draft = ""
                },
                enabled = draft.isNotBlank(),
                color = Px.Pink,
                textColor = Px.White,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp),
            )
        }
        pending.forEach { r ->
            Text("MOI (envoi en attente) : ${r.text}", style = PxText.BodyS.copy(color = Px.Cyan), modifier = Modifier.padding(top = 6.dp))
        }
        if (messages.isEmpty()) {
            Text("Aucun message pour l'instant.", style = PxText.BodyS, modifier = Modifier.padding(top = 8.dp))
        }
        messages.forEach { m ->
            Column(Modifier.padding(top = 8.dp)) {
                Text(
                    (if (m.fromRider) "MOI" else m.author) + " · " + Fmt.clock(if (m.createdAt > 0) m.createdAt else m.receivedAt),
                    style = PxText.Label.copy(color = if (m.fromRider) Px.Cyan else Px.Pink),
                )
                Text(m.text, style = PxText.Body.copy(color = Px.White))
            }
        }
    }
}
