package fr.pixelride.app

import android.app.Application
import fr.pixelride.app.data.RouteRepository
import fr.pixelride.app.data.SecureTokenStore
import fr.pixelride.app.data.SettingsRepository
import fr.pixelride.app.data.db.PixelRideDatabase
import fr.pixelride.app.data.db.RideEntity
import fr.pixelride.app.data.db.RoomInboxStore
import fr.pixelride.app.data.db.RoomOutboxStore
import fr.pixelride.app.media.MediaRepository
import fr.pixelride.app.notify.Notifier
import fr.pixelride.app.notify.ReplyRepository
import fr.pixelride.app.recording.RecordingStateHolder
import fr.pixelride.app.update.AppUpdater
import fr.pixelride.core.api.PixelRideApi
import fr.pixelride.core.messages.MessageAcker
import fr.pixelride.core.messages.MessageInbox
import fr.pixelride.core.model.ChatMessage
import fr.pixelride.core.model.LiveStats
import fr.pixelride.core.model.SessionInfo
import fr.pixelride.core.model.SessionSummary
import fr.pixelride.core.recording.ActiveRecording
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.OkHttpClient

/** Dépendances de l'application (injection manuelle, une seule instance par processus). */
class AppContainer(private val app: Application) {
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val tokens = SecureTokenStore()
    val settings = SettingsRepository(app, tokens)
    val db: PixelRideDatabase = PixelRideDatabase.create(app)
    val outbox = RoomOutboxStore(db.outboxDao())
    val inboxStore = RoomInboxStore(db.messageDao())
    val routes = RouteRepository(app)
    val notifier = Notifier(app)
    val replies = ReplyRepository(app, db.messageDao())
    val media = MediaRepository(app)
    val recordingState = RecordingStateHolder()
    val updater = AppUpdater(app, this)
    val httpClient: OkHttpClient = PixelRideApi.defaultClient()

    private val userAgent = "PixelRide-Android/${BuildConfig.VERSION_NAME}"

    fun apiFor(serverUrl: String, token: String): PixelRideApi =
        PixelRideApi(serverUrl, token, httpClient, userAgent = userAgent)

    /** Client de l'API avec l'adresse et le jeton enregistrés ; null si l'appli n'est pas configurée. */
    suspend fun api(): PixelRideApi? {
        val s = settings.current()
        if (!s.isConfigured) return null
        val token = tokens.decrypt(s.encryptedToken) ?: return null
        return apiFor(s.serverUrl, token)
    }

    /**
     * Boîte de réception des messages : notification unique par message puis accusé de réception
     * (WebSocket si ouvert, sinon HTTP).
     */
    fun newInbox(
        api: PixelRideApi,
        socketAck: ((String) -> Boolean)?,
        onNewMessage: (String, ChatMessage) -> Unit = { _, _ -> },
    ): MessageInbox = MessageInbox(
        store = inboxStore,
        notifier = { sessionId, message ->
            notifier.showFriendMessage(sessionId, message)
            onNewMessage(sessionId, message)
        },
        acker = MessageAcker { id -> socketAck?.invoke(id) == true || runCatching { api.ackMessage(id) }.isSuccess },
    )

    /** Mémorise une nouvelle sortie et la marque en cours. */
    suspend fun beginRide(session: SessionInfo, shareUrl: String): ActiveRecording {
        val rec = ActiveRecording(
            sessionId = session.id,
            routeId = session.routeId,
            routeName = session.routeName,
            shareUrl = shareUrl,
            startedAt = session.startedAt.takeIf { it > 0 } ?: System.currentTimeMillis(),
            manualPause = session.status == "paused",
        )
        settings.setActiveRecording(rec)
        val dao = db.rideDao()
        val existing = dao.byId(session.id)
        dao.upsert(
            (existing ?: RideEntity(session.id, session.routeId, session.routeName, shareUrl, rec.startedAt))
                .copy(status = "live", shareUrl = shareUrl.ifBlank { existing?.shareUrl.orEmpty() }),
        )
        return rec
    }

    /** Recopie les dernières statistiques du serveur dans l'historique local. */
    suspend fun updateRideStats(sessionId: String, s: LiveStats) {
        val dao = db.rideDao()
        val ride = dao.byId(sessionId) ?: return
        dao.upsert(
            ride.copy(
                distM = s.distDoneM,
                elapsedS = s.elapsedS,
                movingS = s.movingS,
                pauseS = s.pauseS,
                pauseCount = s.pauseCount,
                gainM = s.gainDoneM,
                avgMovingKmh = s.avgMovingKmh,
                maxSpeedKmh = s.maxSpeedKmh,
                arrived = s.arrived,
            ),
        )
    }

    /** Range la sortie dans l'historique, vide le tampon et oublie l'enregistrement en cours. */
    suspend fun finalizeRide(sessionId: String, summary: SessionSummary?, status: String) {
        val dao = db.rideDao()
        dao.byId(sessionId)?.let { ride ->
            dao.upsert(
                ride.copy(
                    endedAt = System.currentTimeMillis(),
                    status = status,
                    distM = summary?.distM ?: ride.distM,
                    elapsedS = summary?.elapsedS ?: ride.elapsedS,
                    movingS = summary?.movingS ?: ride.movingS,
                    pauseS = summary?.pauseS ?: ride.pauseS,
                    pauseCount = summary?.pauseCount ?: ride.pauseCount,
                    gainM = summary?.gainDoneM ?: ride.gainM,
                    avgMovingKmh = summary?.avgMovingKmh ?: ride.avgMovingKmh,
                    maxSpeedKmh = summary?.maxSpeedKmh ?: ride.maxSpeedKmh,
                    messagesCount = summary?.messagesCount ?: ride.messagesCount,
                    arrived = summary?.arrived ?: ride.arrived,
                ),
            )
        }
        outbox.clear(sessionId)
        settings.clearActiveRecording(sessionId)
    }
}
