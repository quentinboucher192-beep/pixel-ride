package fr.pixelride.app.recording

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.net.ConnectivityManager
import android.net.Network
import android.os.BatteryManager
import android.os.Build
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationAvailability
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.R
import fr.pixelride.app.notify.Notifier
import fr.pixelride.app.notify.Speaker
import fr.pixelride.core.api.PixelRideApi
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.location.FilterResult
import fr.pixelride.core.location.PointFilter
import fr.pixelride.core.location.RawFix
import fr.pixelride.core.messages.MessageInbox
import fr.pixelride.core.model.ChatMessage
import fr.pixelride.core.model.PointsResponse
import fr.pixelride.core.recording.ActiveRecording
import fr.pixelride.core.upload.ControlType
import fr.pixelride.core.upload.PendingControl
import fr.pixelride.core.upload.UploadLoop
import fr.pixelride.core.upload.Uploader
import fr.pixelride.core.ws.DeviceEvent
import fr.pixelride.core.ws.DeviceSocket
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * Service au premier plan (type « location ») qui enregistre la sortie :
 * GPS haute précision à 1 point/s → filtre (précision ≤ 30 m) → tampon Room → envoi par lots
 * (toutes les 5 s par défaut) avec renvoi automatique, WebSocket des messages, notifications.
 *
 * Il survit à l'écran éteint et à l'arrière-plan, et reprend seul si le système le tue
 * (START_STICKY + état persistant dans DataStore + tampon Room).
 */
class RecordingService : LifecycleService() {

    private val container get() = (application as PixelRideApp).container
    private val state get() = container.recordingState

    private lateinit var fused: FusedLocationProviderClient
    private var wakeLock: PowerManager.WakeLock? = null
    private var speaker: Speaker? = null

    private var recording: ActiveRecording? = null
    private var api: PixelRideApi? = null
    private var uploadLoop: UploadLoop? = null
    private var loopJob: Job? = null
    private var socket: DeviceSocket? = null
    private var inbox: MessageInbox? = null
    private val filter = PointFilter()
    private var locationCallback: LocationCallback? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var stopHandOff: Job? = null

    @Volatile
    private var intervalMs = UploadLoop.DEFAULT_INTERVAL_MS

    @Volatile
    private var ttsEnabled = false
    private var lastNotificationAt = 0L
    private var fixesSinceCount = 0
    private val commands = Mutex()

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        lifecycleScope.launch {
            container.settings.settings
                .map { it.uploadIntervalS to it.ttsEnabled }
                .distinctUntilChanged()
                .collect { (interval, tts) ->
                    val newMs = interval * 1000L
                    val changed = newMs != intervalMs
                    intervalMs = newMs
                    ttsEnabled = tts
                    if (!tts) {
                        speaker?.shutdown()
                        speaker = null
                    }
                    if (changed) uploadLoop?.wakeUp()
                }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        if (!enterForeground()) {
            lifecycleScope.launch { onForegroundRefused() }
            return START_NOT_STICKY
        }
        val action = intent?.action ?: ACTION_START
        lifecycleScope.launch {
            commands.withLock {
                when (action) {
                    ACTION_START -> bootstrap(force = false)
                    ACTION_RECONFIGURE -> bootstrap(force = true)
                    ACTION_PAUSE -> pause()
                    ACTION_RESUME -> resume()
                    ACTION_STOP -> requestStop()
                }
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        tearDownSession()
        speaker?.shutdown()
        speaker = null
        releaseWakeLock()
        super.onDestroy()
    }

    // ---------------------------------------------------------------------------------------------
    // Cycle de vie de la session

    private suspend fun bootstrap(force: Boolean) {
        val rec = container.settings.current().activeRecording
        if (rec == null) {
            shutdown()
            return
        }
        if (!force && recording?.sessionId == rec.sessionId && loopJob?.isActive == true) {
            recording = rec
            updateNotification(force = true)
            return
        }
        tearDownSession()
        val api = container.api()
        if (api == null) {
            container.notifier.alert("Enregistrement impossible", "Adresse du serveur ou jeton d'appareil manquant : ouvrez les réglages de Que des watts.")
            shutdown()
            return
        }
        this.api = api
        recording = rec
        acquireWakeLock()
        filter.resumeAfter(container.outbox.lastPointTime(rec.sessionId))
        state.update {
            it.copy(
                active = rec,
                phase = phaseOf(rec),
                summary = null,
                notice = if (rec.stopRequested) "Envoi des derniers points…" else null,
            )
        }

        val socket = DeviceSocket(
            client = api.httpClient,
            requestFactory = { api.webSocketRequest(rec.sessionId) },
            scope = lifecycleScope,
            listener = socketListener,
        )
        this.socket = socket
        inbox = container.newInbox(api, socketAck = { id -> socket.sendAck(id) }, onNewMessage = ::onFriendMessage)

        val loop = UploadLoop(
            uploader = Uploader(api, container.outbox),
            sessionId = rec.sessionId,
            intervalMs = { intervalMs },
            listener = uploaderListener,
            onStatus = { status ->
                state.update { it.copy(upload = status) }
                refreshPendingCount()
            },
        )
        uploadLoop = loop
        loopJob = lifecycleScope.launch(Dispatchers.IO) {
            val result = loop.run()
            withContext(NonCancellable) { onLoopFinished(rec, result) }
        }
        socket.start()
        registerNetworkCallback()
        if (rec.manualPause || rec.stopRequested) stopLocation() else startLocation()
        if (rec.stopRequested) {
            loop.wakeUp()
            scheduleStopHandOff(rec)
        }
        refreshPendingCount()
        updateNotification(force = true)
    }

    private suspend fun pause() {
        val rec = recording ?: return
        if (rec.manualPause || rec.stopRequested) return
        stopLocation()
        container.outbox.addControl(rec.sessionId, ControlType.PAUSE, controlTime(rec.sessionId))
        val updated = container.settings.updateActiveRecording(rec.sessionId) { it.copy(manualPause = true) } ?: rec.copy(manualPause = true)
        recording = updated
        state.update { it.copy(active = updated, phase = RecordingPhase.PAUSED, gpsSpeedKmh = null) }
        uploadLoop?.wakeUp()
        updateNotification(force = true)
    }

    private suspend fun resume() {
        val rec = recording ?: return
        if (!rec.manualPause || rec.stopRequested) return
        container.outbox.addControl(rec.sessionId, ControlType.RESUME, controlTime(rec.sessionId))
        val updated = container.settings.updateActiveRecording(rec.sessionId) { it.copy(manualPause = false) } ?: rec.copy(manualPause = false)
        recording = updated
        state.update { it.copy(active = updated, phase = RecordingPhase.RECORDING) }
        startLocation()
        uploadLoop?.wakeUp()
        updateNotification(force = true)
    }

    private suspend fun requestStop() {
        if (recording == null) bootstrap(force = false)
        val rec = recording ?: return
        if (rec.stopRequested) {
            uploadLoop?.wakeUp()
            return
        }
        stopLocation()
        container.outbox.addControl(rec.sessionId, ControlType.STOP, controlTime(rec.sessionId))
        val updated = container.settings.updateActiveRecording(rec.sessionId) { it.copy(stopRequested = true) } ?: rec.copy(stopRequested = true)
        recording = updated
        container.db.rideDao().byId(rec.sessionId)?.let { container.db.rideDao().upsert(it.copy(status = "finishing")) }
        state.update { it.copy(active = updated, phase = RecordingPhase.STOPPING, gpsSpeedKmh = null, notice = "Envoi des derniers points…") }
        uploadLoop?.wakeUp()
        scheduleStopHandOff(updated)
        updateNotification(force = true)
    }

    /**
     * Si l'arrêt n'a pas pu être transmis rapidement (pas de réseau), WorkManager termine l'envoi
     * dès que possible et le service s'arrête.
     */
    private fun scheduleStopHandOff(rec: ActiveRecording) {
        stopHandOff?.cancel()
        stopHandOff = lifecycleScope.launch {
            delay(STOP_GRACE_MS)
            commands.withLock {
                if (loopJob?.isActive == true && recording?.sessionId == rec.sessionId) {
                    SessionUploadWorker.enqueue(this@RecordingService, rec.sessionId, finish = true)
                    state.update { it.copy(notice = "Pas de réseau : l'arrivée sera envoyée automatiquement dès son retour.") }
                    tearDownSession()
                    shutdown()
                }
            }
        }
    }

    private suspend fun onLoopFinished(rec: ActiveRecording, result: Uploader.Result) {
        when {
            result is Uploader.Result.Drained && result.finished -> {
                val summary = result.stopResponse?.summary
                container.finalizeRide(rec.sessionId, summary, status = "finished")
                state.update { it.copy(phase = RecordingPhase.FINISHED, summary = summary, notice = null, pendingPoints = 0) }
            }
            result is Uploader.Result.Failed && result.kind == Uploader.FailureKind.SESSION_CLOSED -> {
                container.finalizeRide(rec.sessionId, null, status = "closed")
                state.update {
                    it.copy(phase = RecordingPhase.CLOSED_BY_SERVER, notice = "La sortie a été terminée côté serveur (${result.error.userMessage}).")
                }
                container.notifier.alert("Sortie terminée", "Le serveur a clos la sortie « ${rec.routeName} ».", Notifier.ID_SESSION_END)
            }
            else -> return
        }
        lifecycleScope.launch {
            commands.withLock {
                if (recording?.sessionId == rec.sessionId) {
                    tearDownSession()
                    shutdown()
                }
            }
        }
    }

    /** Le service n'a pas pu passer au premier plan (permission de localisation retirée…). */
    private suspend fun onForegroundRefused() {
        val rec = container.settings.current().activeRecording
        if (rec != null) {
            SessionUploadWorker.enqueue(this, rec.sessionId, finish = rec.stopRequested)
            container.notifier.alert(
                "Enregistrement suspendu",
                "Android a empêché la reprise de l'enregistrement. Ouvrez Que des watts pour reprendre « ${rec.routeName} ».",
            )
        }
        stopSelf()
    }

    private fun tearDownSession() {
        stopLocation()
        socket?.stop()
        socket = null
        stopHandOff?.cancel()
        stopHandOff = null
        loopJob?.cancel()
        loopJob = null
        uploadLoop = null
        inbox = null
        api = null
        recording = null
        unregisterNetworkCallback()
    }

    private fun shutdown() {
        releaseWakeLock()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun phaseOf(rec: ActiveRecording) = when {
        rec.stopRequested -> RecordingPhase.STOPPING
        rec.manualPause -> RecordingPhase.PAUSED
        else -> RecordingPhase.RECORDING
    }

    /** Heure d'une commande : jamais avant le dernier point enregistré (ordre chronologique). */
    private suspend fun controlTime(sessionId: String): Long = maxOf(
        System.currentTimeMillis(),
        (container.outbox.lastPointTime(sessionId) ?: 0L) + 1,
        (filter.lastTime ?: 0L) + 1,
    )

    // ---------------------------------------------------------------------------------------------
    // Envoi et messages

    private val uploaderListener = object : Uploader.Listener {
        override suspend fun onPointsResponse(sessionId: String, response: PointsResponse, sentCount: Int) {
            val stats = response.stats
            if (stats != null) {
                state.update { it.copy(stats = stats, statsReceivedAt = System.currentTimeMillis()) }
                container.updateRideStats(sessionId, stats)
            }
            container.db.rideDao().addPoints(sessionId, sentCount)
            if (response.messages.isNotEmpty()) inbox?.onMessages(sessionId, response.messages)
            refreshPendingCount()
            updateNotification(force = false)
        }

        override suspend fun onControlDone(sessionId: String, control: PendingControl, outcome: Uploader.ControlOutcome) {
            refreshPendingCount()
        }

        override suspend fun onPointsDropped(sessionId: String, count: Int, error: fr.pixelride.core.api.ApiException) {
            state.update { it.copy(droppedPoints = it.droppedPoints + count) }
        }
    }

    private val socketListener = object : DeviceSocket.Listener {
        override fun onEvent(event: DeviceEvent) {
            when (event) {
                is DeviceEvent.Message -> lifecycleScope.launch {
                    val sid = recording?.sessionId ?: return@launch
                    inbox?.onMessage(sid, event.message)
                }
                DeviceEvent.Stopped -> uploadLoop?.wakeUp()
                else -> Unit
            }
        }

        override fun onConnectionChanged(connected: Boolean) {
            state.update { it.copy(socketConnected = connected) }
        }
    }

    private fun onFriendMessage(sessionId: String, message: ChatMessage) {
        if (!ttsEnabled) return
        val s = speaker ?: Speaker(this).also { speaker = it }
        s.say("Message de ${message.author} : ${message.text}")
    }

    private suspend fun refreshPendingCount() {
        val sid = recording?.sessionId ?: return
        val count = container.outbox.countPoints(sid)
        state.update { it.copy(pendingPoints = count) }
    }

    // ---------------------------------------------------------------------------------------------
    // GPS

    private fun hasLocationPermission() =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    private fun startLocation() {
        if (locationCallback != null) return
        if (!hasLocationPermission()) {
            state.update { it.copy(notice = "Autorisez la position précise pour enregistrer.") }
            return
        }
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1_000L)
            .setMinUpdateIntervalMillis(1_000L)
            .setWaitForAccurateLocation(false)
            .build()
        val callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                for (location in result.locations) onLocation(location)
            }

            override fun onLocationAvailability(availability: LocationAvailability) {
                state.update { it.copy(gpsAvailable = availability.isLocationAvailable) }
            }
        }
        locationCallback = callback
        fused.requestLocationUpdates(request, callback, Looper.getMainLooper())
            .addOnFailureListener { e -> state.update { it.copy(notice = "GPS indisponible : ${e.message}") } }
    }

    private fun stopLocation() {
        locationCallback?.let { fused.removeLocationUpdates(it) }
        locationCallback = null
    }

    private fun onLocation(location: Location) {
        val rec = recording ?: return
        if (rec.manualPause || rec.stopRequested) return
        // Heure de la position déduite de l'horloge monotone (insensible aux erreurs d'heure GPS).
        val ageMs = ((SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos) / 1_000_000L).coerceAtLeast(0L)
        val t = System.currentTimeMillis() - ageMs
        val altitude = when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && location.hasMslAltitude() -> location.mslAltitudeMeters
            location.hasAltitude() -> location.altitude
            else -> null
        }
        val battery = batteryPercent()
        val fix = RawFix(
            t = t,
            lat = location.latitude,
            lon = location.longitude,
            accuracyM = if (location.hasAccuracy()) location.accuracy.toDouble() else null,
            altitudeM = altitude,
            speedMps = if (location.hasSpeed()) location.speed.toDouble() else null,
            bearingDeg = if (location.hasBearing()) location.bearing.toDouble() else null,
            batteryPct = battery,
        )
        state.update {
            it.copy(
                gpsSpeedKmh = fix.speedMps?.let { s -> s * 3.6 },
                lastFixAt = t,
                lat = fix.lat,
                lon = fix.lon,
                accuracyM = fix.accuracyM,
                battery = battery,
                gpsAvailable = true,
            )
        }
        when (val result = filter.offer(fix)) {
            is FilterResult.Accepted -> lifecycleScope.launch {
                container.outbox.addPoint(rec.sessionId, result.point)
                if (++fixesSinceCount >= 5) {
                    fixesSinceCount = 0
                    refreshPendingCount()
                    updateNotification(force = false)
                }
            }
            is FilterResult.Rejected -> state.update { it.copy(rejectedFixes = it.rejectedFixes + 1) }
        }
    }

    private fun batteryPercent(): Int? {
        val bm = getSystemService(BatteryManager::class.java) ?: return null
        return bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).takeIf { it in 0..100 }
    }

    // ---------------------------------------------------------------------------------------------
    // Réseau, veille, notification

    private fun registerNetworkCallback() {
        if (networkCallback != null) return
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                // Retour du réseau : on renvoie tout de suite le tampon et on rouvre le WebSocket.
                uploadLoop?.wakeUp()
                socket?.reconnectNow()
            }
        }
        runCatching { cm.registerDefaultNetworkCallback(callback) }.onSuccess { networkCallback = callback }
    }

    private fun unregisterNetworkCallback() {
        val callback = networkCallback ?: return
        runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback) }
        networkCallback = null
    }

    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(PowerManager::class.java) ?: return
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PixelRide:recording").apply {
            setReferenceCounted(false)
            acquire(WAKE_LOCK_MAX_MS)
        }
    }

    private fun releaseWakeLock() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    private fun enterForeground(): Boolean = try {
        ServiceCompat.startForeground(
            this,
            Notifier.ID_RECORDING,
            buildNotification(),
            ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION,
        )
        true
    } catch (e: Exception) {
        // SecurityException (permission retirée) ou démarrage au premier plan interdit.
        false
    }

    private fun buildNotification() = run {
        val s = state.state.value
        val rec = recording ?: s.active
        val title = when (s.phase) {
            RecordingPhase.PAUSED -> "❚❚ EN PAUSE"
            RecordingPhase.STOPPING -> "ENVOI DES DERNIERS POINTS…"
            else -> "● ENREGISTREMENT EN COURS"
        }
        val parts = mutableListOf<String>()
        rec?.routeName?.let { parts += it }
        s.stats?.let { parts += Fmt.km(it.distDoneM) + " · reste " + Fmt.km(it.distRemainingM) }
        s.gpsSpeedKmh?.let { if (s.phase == RecordingPhase.RECORDING) parts += Fmt.speedUnit(it) }
        if (s.pendingPoints > 10) parts += "${Fmt.int(s.pendingPoints.toDouble())} points en attente"
        val action = when (s.phase) {
            RecordingPhase.RECORDING -> NotificationCompat.Action.Builder(0, "PAUSE", servicePendingIntent(ACTION_PAUSE)).build()
            RecordingPhase.PAUSED -> NotificationCompat.Action.Builder(0, "REPRENDRE", servicePendingIntent(ACTION_RESUME)).build()
            else -> null
        }
        container.notifier.recordingNotification(title, parts.joinToString(" · ").ifBlank { getString(R.string.app_name) }, action)
    }

    private fun servicePendingIntent(action: String): PendingIntent = PendingIntent.getService(
        this,
        action.hashCode(),
        Intent(this, RecordingService::class.java).setAction(action),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    @SuppressLint("MissingPermission")
    private fun updateNotification(force: Boolean) {
        val now = SystemClock.elapsedRealtime()
        if (!force && now - lastNotificationAt < 5_000) return
        lastNotificationAt = now
        if (container.notifier.canPost()) {
            androidx.core.app.NotificationManagerCompat.from(this).notify(Notifier.ID_RECORDING, buildNotification())
        }
    }

    companion object {
        const val ACTION_START = "fr.pixelride.action.START"
        const val ACTION_PAUSE = "fr.pixelride.action.PAUSE"
        const val ACTION_RESUME = "fr.pixelride.action.RESUME"
        const val ACTION_STOP = "fr.pixelride.action.STOP"

        /** Recrée les connexions (nouveau serveur ou nouveau jeton). */
        const val ACTION_RECONFIGURE = "fr.pixelride.action.RECONFIGURE"

        private const val STOP_GRACE_MS = 20_000L
        private const val WAKE_LOCK_MAX_MS = 14L * 60 * 60 * 1000

        /** Démarre (ou relance) l'enregistrement décrit par l'état persistant. */
        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, RecordingService::class.java).setAction(ACTION_START))
        }

        fun command(context: Context, action: String) {
            val intent = Intent(context, RecordingService::class.java).setAction(action)
            try {
                context.startService(intent)
            } catch (e: IllegalStateException) {
                ContextCompat.startForegroundService(context, intent)
            }
        }
    }
}
