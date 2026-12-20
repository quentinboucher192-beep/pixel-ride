package fr.pixelride.core.api

import fr.pixelride.core.json.PixelJson
import fr.pixelride.core.model.AckResponse
import fr.pixelride.core.model.Announcement
import fr.pixelride.core.model.AnnouncementRequest
import fr.pixelride.core.model.AnnouncementsResponse
import fr.pixelride.core.model.AppRelease
import fr.pixelride.core.model.ChatMessage
import fr.pixelride.core.model.ControlRequest
import fr.pixelride.core.model.ControlResponse
import fr.pixelride.core.model.CreateSessionRequest
import fr.pixelride.core.model.CreateSessionResponse
import fr.pixelride.core.model.CurrentSessionResponse
import fr.pixelride.core.model.DeviceMe
import fr.pixelride.core.model.DeviceMeRequest
import fr.pixelride.core.model.ErrorResponse
import fr.pixelride.core.model.LatestAppResponse
import fr.pixelride.core.model.LinkResponse
import fr.pixelride.core.model.PairRequest
import fr.pixelride.core.model.PairResponse
import fr.pixelride.core.model.PingResponse
import fr.pixelride.core.model.PointsRequest
import fr.pixelride.core.model.PointsResponse
import fr.pixelride.core.model.PushPrefsRequest
import fr.pixelride.core.model.PushSendRequest
import fr.pixelride.core.model.PushSendResponse
import fr.pixelride.core.model.PushStatus
import fr.pixelride.core.model.QueueStravaResponse
import fr.pixelride.core.model.RouteDetail
import fr.pixelride.core.model.RouteSummary
import fr.pixelride.core.model.RoutesResponse
import fr.pixelride.core.model.SendMessageRequest
import fr.pixelride.core.model.SendMessageResponse
import fr.pixelride.core.model.ServerSession
import fr.pixelride.core.model.ServerSessionsResponse
import fr.pixelride.core.model.SessionInfo
import fr.pixelride.core.model.SessionStrava
import fr.pixelride.core.model.SimulateRequest
import fr.pixelride.core.model.SimulationResponse
import fr.pixelride.core.model.StopResponse
import fr.pixelride.core.model.StravaAppRequest
import fr.pixelride.core.model.StravaPrefsRequest
import fr.pixelride.core.model.StravaStatus
import fr.pixelride.core.model.TrackPoint
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/** Opérations de la session en cours, utilisées par la file d'envoi (remplaçables en test). */
interface RideApi {
    suspend fun sendPoints(sessionId: String, points: List<TrackPoint>): PointsResponse
    suspend fun pause(sessionId: String, t: Long?): ControlResponse
    suspend fun resume(sessionId: String, t: Long?): ControlResponse
    suspend fun stop(sessionId: String): StopResponse
}

/** Résultat de la création d'une session. */
sealed interface CreateSessionResult {
    /** Session créée (201) ou session déjà en cours sur ce parcours renvoyée (200). */
    data class Started(val response: CreateSessionResponse, val alreadyRunning: Boolean) : CreateSessionResult

    /** 409 : une session est déjà en cours sur un autre parcours. */
    data class Conflict(val message: String, val session: SessionInfo?) : CreateSessionResult
}

/**
 * Client de l'API « Appareil » de Que des watts (en-tête `Authorization: Bearer <jeton>`).
 * Toutes les fonctions lèvent [ApiException] en cas d'échec.
 */
class PixelRideApi(
    baseUrl: String,
    private val token: String,
    private val client: OkHttpClient = defaultClient(),
    private val json: Json = PixelJson,
    private val userAgent: String = "PixelRide-Android",
) : RideApi {

    val base: HttpUrl = baseUrl.trimEnd('/').toHttpUrl()

    suspend fun ping(): PingResponse = get(url("api", "device", "ping"), PingResponse.serializer())

    /** Personne de ce téléphone (nom, page, poids). */
    suspend fun me(): DeviceMe = get(url("api", "device", "me"), DeviceMe.serializer())

    /** Poids de la personne de ce téléphone (30 à 200 kg) : sert aux watts et aux kcal du direct. */
    suspend fun setMass(kg: Double): DeviceMe =
        send("PUT", url("api", "device", "me"), DeviceMeRequest.serializer(), DeviceMeRequest(kg), DeviceMe.serializer())

    /** Alertes des amis : nombre d'appareils abonnés sur le site et préférences. */
    suspend fun pushStatus(): PushStatus = get(url("api", "device", "push"), PushStatus.serializer())

    suspend fun setPushPrefs(start: Boolean? = null, finish: Boolean? = null, sims: Boolean? = null): PushStatus = send(
        "PUT",
        url("api", "device", "push", "prefs"),
        PushPrefsRequest.serializer(),
        PushPrefsRequest(start, finish, sims),
        PushStatus.serializer(),
    )

    /** Notification à tous les abonnés (au plus une toutes les 15 s) ; renvoie le nombre d'abonnés. */
    suspend fun sendPush(text: String): Int =
        post(url("api", "device", "push"), PushSendRequest.serializer(), PushSendRequest(text), PushSendResponse.serializer()).subscribers

    /** Appairage : échange le code du QR code de l'admin contre le jeton d'appareil (sans jeton). */
    /** Échange le code du QR contre le jeton de ce téléphone (et la personne qu'il suit). */
    suspend fun claimPairing(code: String): PairResponse =
        post(url("api", "pair"), PairRequest.serializer(), PairRequest(code), PairResponse.serializer())

    suspend fun routes(): List<RouteSummary> =
        get(url("api", "device", "routes"), RoutesResponse.serializer()).routes

    suspend fun route(id: String): RouteDetail = get(url("api", "device", "routes", id), RouteDetail.serializer())

    suspend fun currentSession(): CurrentSessionResponse =
        get(url("api", "device", "session"), CurrentSessionResponse.serializer())

    suspend fun createSession(routeId: String): CreateSessionResult {
        val request = newRequest(url("api", "device", "sessions"))
            .post(jsonBody(CreateSessionRequest.serializer(), CreateSessionRequest(routeId)))
            .build()
        val (code, body) = execute(request)
        return when {
            code == 200 || code == 201 ->
                CreateSessionResult.Started(decode(CreateSessionResponse.serializer(), body), alreadyRunning = code == 200)
            code == 409 -> {
                val err = runCatching { json.decodeFromString(ErrorResponse.serializer(), body) }.getOrNull()
                CreateSessionResult.Conflict(err?.error ?: "Une session est déjà en cours", err?.session)
            }
            else -> throw httpError(code, body, null)
        }
    }

    override suspend fun sendPoints(sessionId: String, points: List<TrackPoint>): PointsResponse =
        post(url("api", "device", "sessions", sessionId, "points"), PointsRequest.serializer(), PointsRequest(points), PointsResponse.serializer())

    override suspend fun pause(sessionId: String, t: Long?): ControlResponse =
        post(url("api", "device", "sessions", sessionId, "pause"), ControlRequest.serializer(), ControlRequest(t), ControlResponse.serializer())

    override suspend fun resume(sessionId: String, t: Long?): ControlResponse =
        post(url("api", "device", "sessions", sessionId, "resume"), ControlRequest.serializer(), ControlRequest(t), ControlResponse.serializer())

    override suspend fun stop(sessionId: String): StopResponse {
        val request = newRequest(url("api", "device", "sessions", sessionId, "stop"))
            .post("{}".toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return call(request, StopResponse.serializer())
    }

    suspend fun sendMessage(sessionId: String, text: String): ChatMessage =
        post(
            url("api", "device", "sessions", sessionId, "messages"),
            SendMessageRequest.serializer(),
            SendMessageRequest(text),
            SendMessageResponse.serializer(),
        ).message

    suspend fun ackMessage(messageId: String): AckResponse {
        val request = newRequest(url("api", "device", "messages", messageId, "ack"))
            .post("{}".toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return call(request, AckResponse.serializer())
    }

    // --- Photos et vidéos de la sortie ---

    /**
     * Envoie une photo (JPEG) ou une vidéo (MP4) prise pendant la sortie [sessionId], avec son heure
     * de prise de vue [t] (ms) et une légende facultative. [poster] : image d'attente JPEG d'une vidéo.
     * Le serveur retire les métadonnées cachées et place le fichier sur la carte à l'heure [t].
     */
    suspend fun uploadMedia(sessionId: String, file: File, video: Boolean, t: Long, caption: String = "", poster: File? = null): ChatMessage {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("t", t.toString())
            .addFormDataPart("caption", caption.take(140))
            .addFormDataPart(
                "file",
                if (video) "video.mp4" else "photo.jpg",
                file.asRequestBody((if (video) "video/mp4" else "image/jpeg").toMediaType()),
            )
        if (poster != null) form.addFormDataPart("poster", "poster.jpg", poster.asRequestBody("image/jpeg".toMediaType()))
        val request = newRequest(url("api", "device", "sessions", sessionId, "media")).post(form.build()).build()
        val slowClient = client.newBuilder().writeTimeout(3, TimeUnit.MINUTES).readTimeout(90, TimeUnit.SECONDS).build()
        val (code, body, retryAfter) = executeFull(request, slowClient)
        if (code !in 200..299) throw httpError(code, body, retryAfter)
        return decode(SendMessageResponse.serializer(), body).message
    }

    /** Supprime une photo ou une vidéo envoyée (elle disparaît du direct et du replay). */
    suspend fun deleteMedia(messageId: String) {
        val (code, body, retryAfter) = executeFull(newRequest(url("api", "device", "media", messageId)).delete().build())
        if (code !in 200..299) throw httpError(code, body, retryAfter)
    }

    // --- Sorties annoncées ---

    /** Sorties à venir annoncées par la personne de ce téléphone. */
    suspend fun announcements(): List<Announcement> =
        get(url("api", "device", "announcements"), AnnouncementsResponse.serializer()).announcements

    /** Annonce une sortie (heure de départ [startsAt] en ms) ; renvoie la liste à jour. */
    suspend fun announce(routeId: String, startsAt: Long, note: String, notify: Boolean): List<Announcement> = post(
        url("api", "device", "announcements"),
        AnnouncementRequest.serializer(),
        AnnouncementRequest(routeId, startsAt, note.trim().ifEmpty { null }, notify),
        AnnouncementsResponse.serializer(),
    ).announcements

    suspend fun deleteAnnouncement(id: String): List<Announcement> =
        call(newRequest(url("api", "device", "announcements", id)).delete().build(), AnnouncementsResponse.serializer()).announcements

    // --- Strava ---

    suspend fun stravaStatus(): StravaStatus = get(url("api", "device", "strava"), StravaStatus.serializer())

    /** Clés de l'application Strava ; un secret vide garde celui déjà enregistré sur le serveur. */
    suspend fun saveStravaApp(clientId: String, clientSecret: String): StravaStatus = send(
        "PUT",
        url("api", "device", "strava", "app"),
        StravaAppRequest.serializer(),
        StravaAppRequest(clientId, clientSecret),
        StravaStatus.serializer(),
    )

    suspend fun setStravaPrefs(rides: Boolean? = null, sims: Boolean? = null): StravaStatus = send(
        "PUT",
        url("api", "device", "strava", "prefs"),
        StravaPrefsRequest.serializer(),
        StravaPrefsRequest(rides, sims),
        StravaStatus.serializer(),
    )

    /** Adresse de la page d'autorisation Strava (à ouvrir dans le navigateur ; retour vers l'appli). */
    suspend fun stravaLinkUrl(): String = call(emptyPost(url("api", "device", "strava", "link")), LinkResponse.serializer()).url

    suspend fun unlinkStrava(): StravaStatus = call(newRequest(url("api", "device", "strava")).delete().build(), StravaStatus.serializer())

    // --- Sorties du serveur ---

    /** Dernières sorties terminées ou interrompues (vraies et simulées) avec leur état Strava. */
    suspend fun serverSessions(): List<ServerSession> =
        get(url("api", "device", "sessions"), ServerSessionsResponse.serializer()).sessions

    /** (Re)envoie une sortie terminée sur Strava. */
    suspend fun sendToStrava(sessionId: String): SessionStrava =
        call(emptyPost(url("api", "device", "sessions", sessionId, "strava")), QueueStravaResponse.serializer()).strava

    /** Trace GPX d'une sortie terminée (à importer dans Garmin Connect). */
    suspend fun sessionGpx(sessionId: String): String {
        val request = newRequest(url("api", "device", "sessions", sessionId, "export.gpx"))
            .header("Accept", "application/gpx+xml")
            .get()
            .build()
        val (code, body, retryAfter) = executeFull(request)
        if (code !in 200..299) throw httpError(code, body, retryAfter)
        return body
    }

    // --- Simulation ---

    suspend fun simulate(routeId: String, factor: Int, flatKmh: Double, strava: Boolean?): SimulationResponse = post(
        url("api", "device", "routes", routeId, "simulate"),
        SimulateRequest.serializer(),
        SimulateRequest(factor, flatKmh, strava),
        SimulationResponse.serializer(),
    )

    suspend fun simulation(): SimulationResponse = get(url("api", "device", "simulation"), SimulationResponse.serializer())

    suspend fun stopSimulation() {
        val (code, body, retryAfter) = executeFull(emptyPost(url("api", "device", "simulation", "stop")))
        if (code !in 200..299) throw httpError(code, body, retryAfter)
    }

    // --- Mise à jour de l'appli ---

    /** Dernière version publiée sur le serveur (null : aucune). */
    suspend fun latestApp(): AppRelease? = get(url("api", "device", "app"), LatestAppResponse.serializer()).latest

    /**
     * Télécharge l'APK d'une version dans [dest] (remplacé) et renvoie le nombre d'octets reçus.
     * [onProgress] reçoit le total déjà écrit ; l'annulation de la coroutine interrompt le transfert.
     */
    suspend fun downloadApk(versionCode: Int, dest: File, onProgress: (Long) -> Unit = {}): Long = withContext(Dispatchers.IO) {
        val request = newRequest(url("api", "device", "app", versionCode.toString(), "apk"))
            .header("Accept", "application/vnd.android.package-archive")
            .get()
            .build()
        val slowClient = client.newBuilder().readTimeout(60, TimeUnit.SECONDS).build()
        val response = try {
            slowClient.newCall(request).await()
        } catch (e: IOException) {
            throw ApiException.Network(e)
        }
        response.use { r ->
            if (!r.isSuccessful) throw httpError(r.code, runCatching { r.body?.string() }.getOrNull().orEmpty(), null)
            val body = r.body ?: throw ApiException.BadResponse("APK vide")
            try {
                var total = 0L
                dest.outputStream().use { out ->
                    body.byteStream().use { input ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            ensureActive()
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            total += n
                            onProgress(total)
                        }
                    }
                }
                total
            } catch (e: IOException) {
                throw ApiException.Network(e)
            }
        }
    }

    /** Requête d'ouverture du WebSocket de l'appareil (OkHttp accepte les URL https pour un WebSocket). */
    fun webSocketRequest(sessionId: String): Request =
        newRequest(url("api", "device", "sessions", sessionId, "ws")).build()

    /** Client HTTP brut (partagé avec le WebSocket). */
    val httpClient: OkHttpClient get() = client

    // ---------------------------------------------------------------------------------------------

    private fun url(vararg segments: String): HttpUrl {
        val builder = base.newBuilder()
        segments.forEach { builder.addPathSegment(it) }
        return builder.build()
    }

    private fun newRequest(url: HttpUrl): Request.Builder = Request.Builder()
        .url(url)
        .header("Authorization", "Bearer $token")
        .header("Accept", "application/json")
        .header("User-Agent", userAgent)

    private suspend fun <T> get(url: HttpUrl, serializer: KSerializer<T>): T =
        call(newRequest(url).get().build(), serializer)

    private suspend fun <B, T> post(url: HttpUrl, bodySerializer: KSerializer<B>, body: B, serializer: KSerializer<T>): T =
        call(newRequest(url).post(jsonBody(bodySerializer, body)).build(), serializer)

    private suspend fun <B, T> send(method: String, url: HttpUrl, bodySerializer: KSerializer<B>, body: B, serializer: KSerializer<T>): T =
        call(newRequest(url).method(method, jsonBody(bodySerializer, body)).build(), serializer)

    private fun emptyPost(url: HttpUrl): Request = newRequest(url).post("{}".toRequestBody(JSON_MEDIA_TYPE)).build()

    private fun <B> jsonBody(serializer: KSerializer<B>, body: B): RequestBody =
        json.encodeToString(serializer, body).toRequestBody(JSON_MEDIA_TYPE)

    private suspend fun <T> call(request: Request, serializer: KSerializer<T>): T {
        val (code, body, retryAfter) = executeFull(request)
        if (code !in 200..299) throw httpError(code, body, retryAfter)
        return decode(serializer, body)
    }

    private suspend fun <T> decode(serializer: KSerializer<T>, body: String): T = withContext(Dispatchers.Default) { decodeNow(serializer, body) }

    private fun <T> decodeNow(serializer: KSerializer<T>, body: String): T = try {
        json.decodeFromString(serializer, body)
    } catch (e: SerializationException) {
        throw ApiException.BadResponse("JSON invalide : ${e.message}", e)
    } catch (e: IllegalArgumentException) {
        throw ApiException.BadResponse("JSON invalide : ${e.message}", e)
    }

    private fun httpError(code: Int, body: String, retryAfterS: Long?): ApiException.Http {
        val message = runCatching { json.decodeFromString(ErrorResponse.serializer(), body).error }.getOrNull()
        return ApiException.Http(code, message, body.take(2000), retryAfterS)
    }

    private suspend fun execute(request: Request): Pair<Int, String> {
        val (code, body) = executeFull(request)
        return code to body
    }

    private data class RawResponse(val code: Int, val body: String, val retryAfterS: Long?)

    /** Sûre depuis n'importe quel thread (y compris le thread principal d'Android) : tout se fait sur IO. */
    private suspend fun executeFull(request: Request, http: OkHttpClient = client): RawResponse = withContext(Dispatchers.IO) {
        val response = try {
            http.newCall(request).await()
        } catch (e: IOException) {
            throw ApiException.Network(e)
        }
        response.use {
            val body = try {
                it.body?.string().orEmpty()
            } catch (e: IOException) {
                throw ApiException.Network(e)
            }
            RawResponse(it.code, body, it.header("Retry-After")?.trim()?.toLongOrNull())
        }
    }

    companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        fun defaultClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }
}

/** Exécute un appel OkHttp de façon suspendue (annulé si la coroutine l'est). */
suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
            if (!cont.isCancelled) cont.resumeWithException(e)
        }

        override fun onResponse(call: Call, response: Response) {
            cont.resume(response) { _, _, _ -> response.close() }
        }
    })
    cont.invokeOnCancellation { runCatching { cancel() } }
}
