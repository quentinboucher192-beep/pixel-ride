package fr.pixelride.core.model

import fr.pixelride.core.json.LenientLongSerializer
import kotlinx.serialization.Serializable

// Modèles de l'API Que des watts (voir docs/API.md et shared/src/types.ts).
// Les heures sont en millisecondes depuis l'époque Unix, les distances en mètres,
// les vitesses des statistiques en km/h (m/s dans les points GPS bruts).
// Tous les champs non essentiels ont une valeur par défaut pour tolérer les évolutions du serveur.

/** Limites imposées par le serveur. */
object ApiLimits {
    /** Nombre maximal de points par lot. */
    const val MAX_POINTS_PER_BATCH = 1000

    /** Longueur maximale d'un message. */
    const val MAX_MESSAGE_LENGTH = 140
}

@Serializable
data class RouteSummary(
    val id: String,
    val slug: String = "",
    val name: String,
    val description: String = "",
    val color: String = "#ffcc00",
    val distanceM: Double = 0.0,
    val gainM: Double = 0.0,
    val lossM: Double = 0.0,
    val stars: Int = 1,
    /** bike, trail ou hike (voir [Sport]). */
    val sport: String = "bike",
    /** [minLat, minLon, maxLat, maxLon] */
    val bbox: List<Double> = emptyList(),
    @Serializable(with = LenientLongSerializer::class)
    val updatedAt: Long = 0,
)

@Serializable
data class RoutesResponse(val routes: List<RouteSummary> = emptyList())

/** Profil compact : colonnes de deltas entiers (voir [fr.pixelride.core.profile.RouteProfile.decode]). */
@Serializable
data class CompactProfile(
    val v: Int = 1,
    val step: Double = 10.0,
    /** Distance cumulée, deltas en décimètres. */
    val d: List<Long> = emptyList(),
    /** Latitude, deltas en 1e-5 degré. */
    val la: List<Long> = emptyList(),
    /** Longitude, deltas en 1e-5 degré. */
    val lo: List<Long> = emptyList(),
    /** Altitude lissée, deltas en décimètres. */
    val e: List<Long> = emptyList(),
    /** Indices du tracé simplifié (valeurs absolues). */
    val s: List<Int> = emptyList(),
)

@Serializable
data class Checkpoint(
    val id: String,
    val name: String,
    /** ravito, sommet, ville, point_de_vue, danger, autre */
    val kind: String = "autre",
    val lat: Double,
    val lon: Double,
    val distM: Double,
    val note: String = "",
)

@Serializable
data class Segment(
    val id: String,
    val name: String,
    /** montee, grosse_montee, raidard, descente, plat, boss */
    val kind: String = "montee",
    val color: String = "",
    val startM: Double,
    val endM: Double,
    val gainM: Double = 0.0,
    val avgGrade: Double = 0.0,
    val maxGrade: Double = 0.0,
)

@Serializable
data class RouteDetail(
    val route: RouteSummary,
    val profile: CompactProfile,
    val checkpoints: List<Checkpoint> = emptyList(),
    val segments: List<Segment> = emptyList(),
)

@Serializable
data class SessionInfo(
    val id: String,
    val routeId: String,
    val routeSlug: String = "",
    val routeName: String = "",
    /** live, paused, finished, aborted */
    val status: String = "live",
    @Serializable(with = LenientLongSerializer::class)
    val startedAt: Long = 0,
    @Serializable(with = LenientLongSerializer::class)
    val endedAt: Long? = null,
    /** Accélération d'une simulation (null pour une vraie sortie). */
    val simFactor: Double? = null,
    /** Sport du parcours au départ (voir [Sport]). */
    val sport: String = "bike",
) {
    val isOpen: Boolean get() = status == "live" || status == "paused"
}

@Serializable
data class CurrentSessionResponse(
    val session: SessionInfo? = null,
    val shareUrl: String? = null,
)

@Serializable
data class CreateSessionRequest(val routeId: String)

@Serializable
data class CreateSessionResponse(
    val session: SessionInfo,
    val shareUrl: String = "",
    val shareToken: String = "",
)

/** Corps d'erreur commun ; `session` est présent dans le 409 de création de session. */
@Serializable
data class ErrorResponse(
    val error: String? = null,
    val session: SessionInfo? = null,
)

@Serializable
data class PingResponse(
    val ok: Boolean = false,
    val name: String = "",
    @Serializable(with = LenientLongSerializer::class)
    val time: Long = 0,
    /** Personne suivie avec ce téléphone (serveurs récents). */
    val athlete: Athlete? = null,
)

/** Personne suivie : chacune a son téléphone, sa page, son Strava et ses alertes. */
@Serializable
data class Athlete(
    val id: String = "",
    val slug: String = "",
    val name: String = "",
    val color: String = "#ffcc33",
    val main: Boolean = false,
)

/** GET/PUT /api/device/me : la personne de ce téléphone, sa page et son poids. */
@Serializable
data class DeviceMe(
    val athlete: Athlete? = null,
    val massKg: Double = 75.0,
    val pageUrl: String = "",
)

@Serializable
data class DeviceMeRequest(val massKg: Double)

/** Point envoyé par l'appareil. */
@Serializable
data class TrackPoint(
    @Serializable(with = LenientLongSerializer::class)
    val t: Long,
    val lat: Double,
    val lon: Double,
    /** Altitude (m). */
    val ele: Double? = null,
    /** Vitesse GPS (m/s). */
    val spd: Double? = null,
    /** Précision horizontale (m). */
    val acc: Double? = null,
    /** Cap (degrés). */
    val brg: Double? = null,
    /** Batterie (%). */
    val bat: Int? = null,
)

@Serializable
data class PointsRequest(val points: List<TrackPoint>)

@Serializable
data class PointsResponse(
    /** Heure du dernier point accepté par le serveur (ms). */
    @Serializable(with = LenientLongSerializer::class)
    val ack: Long? = null,
    val accepted: Int = 0,
    val rejected: Int = 0,
    val stats: LiveStats? = null,
    /** Messages non encore acquittés (secours du WebSocket). */
    val messages: List<ChatMessage> = emptyList(),
)

@Serializable
data class NextCheckpointInfo(
    val id: String = "",
    val name: String = "",
    val kind: String = "autre",
    /** Distance restante jusqu'au checkpoint (m). */
    val distM: Double = 0.0,
    /** D+ jusqu'au checkpoint (m). */
    val gainM: Double = 0.0,
    @Serializable(with = LenientLongSerializer::class)
    val eta: Long? = null,
)

@Serializable
data class CurrentSegmentInfo(
    val id: String = "",
    val name: String = "",
    val kind: String = "montee",
    val progress: Double = 0.0,
    val remainingM: Double = 0.0,
    val avgGrade: Double = 0.0,
    val maxGrade: Double = 0.0,
    val elapsedS: Double = 0.0,
)

/** Statistiques calculées par le serveur (il fait foi). */
@Serializable
data class LiveStats(
    @Serializable(with = LenientLongSerializer::class)
    val t: Long = 0,
    @Serializable(with = LenientLongSerializer::class)
    val startedAt: Long = 0,
    val lat: Double? = null,
    val lon: Double? = null,
    val hidden: Boolean = false,
    val speedKmh: Double = 0.0,
    val maxSpeedKmh: Double = 0.0,
    val avgMovingKmh: Double = 0.0,
    val avgTotalKmh: Double = 0.0,
    val elapsedS: Double = 0.0,
    val movingS: Double = 0.0,
    val pauseS: Double = 0.0,
    val pauseCount: Int = 0,
    val paused: Boolean = false,
    val manualPause: Boolean = false,
    val pauseCurrentS: Double = 0.0,
    val distDoneM: Double = 0.0,
    val distOnRouteM: Double = 0.0,
    val distRemainingM: Double = 0.0,
    val progress: Double = 0.0,
    val gainDoneM: Double = 0.0,
    val gainRemainingM: Double = 0.0,
    val lossRemainingM: Double = 0.0,
    val gradePct: Double = 0.0,
    val eleM: Double? = null,
    val headingDeg: Double? = null,
    val offRoute: Boolean = false,
    val offRouteM: Double = 0.0,
    val nextCheckpoint: NextCheckpointInfo? = null,
    val segment: CurrentSegmentInfo? = null,
    @Serializable(with = LenientLongSerializer::class)
    val eta: Long? = null,
    val battery: Double? = null,
    val arrived: Boolean = false,
)

@Serializable
data class ChatMessage(
    val id: String,
    val author: String = "",
    val text: String = "",
    val fromRider: Boolean = false,
    @Serializable(with = LenientLongSerializer::class)
    val createdAt: Long = 0,
    @Serializable(with = LenientLongSerializer::class)
    val deliveredAt: Long? = null,
    /** Photo ou vidéo jointe (envoyée par le bouton 📷 de l'appli). */
    val media: MessageMedia? = null,
)

/** Photo ou vidéo prise pendant la sortie (le fichier est servi par le serveur, sans métadonnées). */
@Serializable
data class MessageMedia(
    /** photo ou video */
    val kind: String = "photo",
    val w: Int = 0,
    val h: Int = 0,
    val durS: Double? = null,
    /** Heure de prise de vue (ms). */
    @Serializable(with = LenientLongSerializer::class)
    val t: Long = 0,
    /** Lieu (absent si inconnu ou dans une zone de confidentialité). */
    val lat: Double? = null,
    val lon: Double? = null,
    val poster: Boolean = false,
    val bytes: Long = 0,
) {
    val isVideo: Boolean get() = kind == "video"
}

@Serializable
data class ControlRequest(
    @Serializable(with = LenientLongSerializer::class)
    val t: Long? = null,
)

@Serializable
data class ControlResponse(
    val ok: Boolean = true,
    val status: String? = null,
)

@Serializable
data class CheckpointPass(
    val checkpointId: String = "",
    val name: String = "",
    @Serializable(with = LenientLongSerializer::class)
    val t: Long = 0,
    val elapsedS: Double = 0.0,
)

@Serializable
data class SegmentResult(
    val segmentId: String = "",
    val name: String = "",
    val kind: String = "montee",
    @Serializable(with = LenientLongSerializer::class)
    val startedAt: Long = 0,
    @Serializable(with = LenientLongSerializer::class)
    val endedAt: Long = 0,
    val durationS: Double = 0.0,
    val avgSpeedKmh: Double = 0.0,
)

@Serializable
data class SessionSummary(
    val distM: Double = 0.0,
    val elapsedS: Double = 0.0,
    val movingS: Double = 0.0,
    val pauseS: Double = 0.0,
    val pauseCount: Int = 0,
    val avgMovingKmh: Double = 0.0,
    val avgTotalKmh: Double = 0.0,
    val maxSpeedKmh: Double = 0.0,
    val gainDoneM: Double = 0.0,
    val arrived: Boolean = false,
    val passes: List<CheckpointPass> = emptyList(),
    val segments: List<SegmentResult> = emptyList(),
    val messagesCount: Int = 0,
)

@Serializable
data class StopResponse(
    val ok: Boolean = true,
    val status: String = "finished",
    val summary: SessionSummary? = null,
)

@Serializable
data class SendMessageRequest(val text: String)

@Serializable
data class SendMessageResponse(val message: ChatMessage)

@Serializable
data class AckResponse(
    val ok: Boolean = true,
    @Serializable(with = LenientLongSerializer::class)
    val deliveredAt: Long? = null,
)

// ---------------------------------------------------------------------------------------------
// Strava, sorties du serveur et simulation

@Serializable
data class StravaPrefs(val rides: Boolean = true, val sims: Boolean = true)

/** État de la liaison Strava (le serveur ne renvoie jamais le secret ni les jetons). */
@Serializable
data class StravaStatus(
    val configured: Boolean = false,
    val clientId: String? = null,
    val linked: Boolean = false,
    val athleteName: String? = null,
    @Serializable(with = LenientLongSerializer::class)
    val linkedAt: Long? = null,
    val canUpload: Boolean = false,
    val prefs: StravaPrefs = StravaPrefs(),
    /** Domaine à déclarer dans l'application Strava (« Authorization Callback Domain »). */
    val callbackDomain: String = "",
)

@Serializable
data class StravaAppRequest(val clientId: String, val clientSecret: String)

@Serializable
data class StravaPrefsRequest(val rides: Boolean? = null, val sims: Boolean? = null)

@Serializable
data class LinkResponse(val url: String)

/** Alertes des amis (notifications Web Push du site). */
@Serializable
data class PushPrefs(val start: Boolean = true, val finish: Boolean = true, val sims: Boolean = false)

@Serializable
data class PushStatus(val subscribers: Int = 0, val prefs: PushPrefs = PushPrefs())

@Serializable
data class PushPrefsRequest(val start: Boolean? = null, val finish: Boolean? = null, val sims: Boolean? = null)

@Serializable
data class PushSendRequest(val text: String)

@Serializable
data class PushSendResponse(val subscribers: Int = 0)

/** Appairage par QR code : code à usage unique contre le jeton d'appareil. */
@Serializable
data class PairRequest(val code: String)

@Serializable
data class PairResponse(val token: String, val server: String = "", val athlete: Athlete? = null)

/** Envoi d'une sortie sur Strava. */
@Serializable
data class SessionStrava(
    /** null (rien demandé), queued, uploading, done, duplicate, error */
    val status: String? = null,
    val activityId: String? = null,
    val error: String? = null,
    val url: String? = null,
) {
    val inProgress: Boolean get() = status == "queued" || status == "uploading"
    val sent: Boolean get() = status == "done" || status == "duplicate"
}

@Serializable
data class QueueStravaResponse(val strava: SessionStrava = SessionStrava())

/** Sortie terminée (ou interrompue) connue du serveur : vraie sortie ou simulation. */
@Serializable
data class ServerSession(
    val id: String,
    val routeId: String = "",
    val routeName: String = "",
    val status: String = "finished",
    @Serializable(with = LenientLongSerializer::class)
    val startedAt: Long = 0,
    @Serializable(with = LenientLongSerializer::class)
    val endedAt: Long? = null,
    val simFactor: Double? = null,
    val sport: String = "bike",
    val distM: Double = 0.0,
    val movingS: Double = 0.0,
    val gainM: Double = 0.0,
    val arrived: Boolean = false,
    val strava: SessionStrava = SessionStrava(),
) {
    val isSimulation: Boolean get() = simFactor != null
}

@Serializable
data class ServerSessionsResponse(val sessions: List<ServerSession> = emptyList())

@Serializable
data class SimulateRequest(
    val factor: Int,
    val flatKmh: Double,
    /** Envoyer l'activité sur Strava à l'arrivée (absent : préférences Strava). */
    val strava: Boolean? = null,
)

/** Simulation en cours (session null s'il n'y en a pas). */
@Serializable
data class SimulationResponse(
    val session: SessionInfo? = null,
    val shareUrl: String? = null,
    val stats: LiveStats? = null,
)

/** Dernière version de l'appli publiée sur le serveur (mise à jour automatique). */
@Serializable
data class AppRelease(
    val versionCode: Int,
    val versionName: String = "",
    /** Taille (octets) et SHA-256 (hexadécimal) de l'APK, vérifiés après le téléchargement. */
    val size: Long,
    val sha256: String,
    @Serializable(with = LenientLongSerializer::class)
    val publishedAt: Long = 0,
)

@Serializable
data class LatestAppResponse(val latest: AppRelease? = null)

// ---------------------------------------------------------------------------------------------
// Sorties annoncées (« samedi 9 h, parcours X »)

@Serializable
data class Announcement(
    val id: String,
    val athleteId: String = "",
    val athleteSlug: String = "",
    val athleteName: String = "",
    val routeId: String = "",
    val routeSlug: String = "",
    val routeName: String = "",
    val sport: String = "velo",
    val distanceM: Double = 0.0,
    val gainM: Double = 0.0,
    /** Heure de départ prévue (ms). */
    @Serializable(with = LenientLongSerializer::class)
    val startsAt: Long = 0,
    val note: String = "",
    /** Alertes envoyées aux abonnés (à l'annonce, la veille à 19 h, une heure avant). */
    val notify: Boolean = true,
)

@Serializable
data class AnnouncementRequest(
    val routeId: String,
    val startsAt: Long,
    val note: String? = null,
    val notify: Boolean? = null,
)

@Serializable
data class AnnouncementsResponse(val announcements: List<Announcement> = emptyList())

/** Limites des annonces et des photos/vidéos (identiques à celles du serveur). */
object AnnounceLimits {
    /** Départ dans 5 minutes au moins. */
    const val MIN_LEAD_MS = 5 * 60_000L

    /** 60 jours à l'avance au plus. */
    const val MAX_LEAD_MS = 60 * 86_400_000L

    const val MAX_NOTE_LENGTH = 140
}

object MediaLimits {
    const val MAX_PHOTO_BYTES = 8L * 1024 * 1024
    const val MAX_VIDEO_BYTES = 50L * 1024 * 1024
    const val MAX_POSTER_BYTES = 1L * 1024 * 1024
    const val MAX_VIDEO_S = 60
    const val MAX_CAPTION_LENGTH = 140
}
