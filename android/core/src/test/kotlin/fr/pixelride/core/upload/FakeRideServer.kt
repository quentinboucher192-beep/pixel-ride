package fr.pixelride.core.upload

import fr.pixelride.core.api.ApiException
import fr.pixelride.core.api.RideApi
import fr.pixelride.core.model.ChatMessage
import fr.pixelride.core.model.ControlResponse
import fr.pixelride.core.model.LiveStats
import fr.pixelride.core.model.PointsResponse
import fr.pixelride.core.model.SessionSummary
import fr.pixelride.core.model.StopResponse
import fr.pixelride.core.model.TrackPoint
import java.io.IOException

/**
 * Faux serveur fidèle au contrat : points idempotents (heures déjà reçues ignorées), précision
 * > 100 m rejetée, `ack` = heure du dernier point accepté, messages non acquittés renvoyés.
 */
class FakeRideServer : RideApi {
    val received = mutableListOf<TrackPoint>()
    val calls = mutableListOf<String>()
    val batchSizes = mutableListOf<Int>()
    var status = "live"
    var lastAck: Long? = null

    /** Nombre de prochains appels qui échoueront par coupure réseau. */
    var networkFailures = 0

    /** Code HTTP renvoyé par les prochains appels (consommé à chaque appel). */
    val httpFailures = ArrayDeque<Int>()

    /** Taille maximale acceptée avant un 413. */
    var maxBatch = Int.MAX_VALUE

    /** Heures de points qui font échouer tout le lot en 400. */
    val poisonTimes = mutableSetOf<Long>()

    var pendingMessages = mutableListOf<ChatMessage>()

    private fun fail(name: String) {
        calls += "$name!"
        if (networkFailures > 0) {
            networkFailures--
            throw ApiException.Network(IOException("réseau coupé"))
        }
        httpFailures.removeFirstOrNull()?.let { throw ApiException.Http(it, "erreur $it", null) }
    }

    override suspend fun sendPoints(sessionId: String, points: List<TrackPoint>): PointsResponse {
        fail("points")
        calls.removeAt(calls.size - 1)
        calls += "points(${points.first().t}..${points.last().t})"
        batchSizes += points.size
        if (status == "finished") throw ApiException.Http(409, "Session terminée", null)
        if (points.size > maxBatch) throw ApiException.Http(413, "Trop de points", null)
        if (points.any { it.t in poisonTimes }) throw ApiException.Http(400, "Point invalide", null)
        var accepted = 0
        var rejected = 0
        for (p in points) {
            val last = lastAck
            when {
                last != null && p.t <= last -> Unit // déjà reçu : ignoré
                (p.acc ?: 0.0) > 100 -> rejected++
                else -> {
                    received += p
                    lastAck = p.t
                    accepted++
                }
            }
        }
        return PointsResponse(
            ack = lastAck,
            accepted = accepted,
            rejected = rejected,
            stats = LiveStats(t = lastAck ?: 0, distDoneM = received.size * 10.0),
            messages = pendingMessages.toList(),
        )
    }

    override suspend fun pause(sessionId: String, t: Long?): ControlResponse {
        fail("pause"); calls.removeAt(calls.size - 1); calls += "pause($t)"
        if (status == "paused") throw ApiException.Http(409, "Déjà en pause", null)
        status = "paused"
        return ControlResponse(true, status)
    }

    override suspend fun resume(sessionId: String, t: Long?): ControlResponse {
        fail("resume"); calls.removeAt(calls.size - 1); calls += "resume($t)"
        status = "live"
        return ControlResponse(true, status)
    }

    override suspend fun stop(sessionId: String): StopResponse {
        fail("stop"); calls.removeAt(calls.size - 1); calls += "stop"
        if (status == "finished") throw ApiException.Http(409, "Déjà terminée", null)
        status = "finished"
        return StopResponse(true, "finished", SessionSummary(distM = received.size * 10.0))
    }
}

fun pt(t: Long, acc: Double = 5.0) = TrackPoint(t = t, lat = 45.0 + t * 1e-6, lon = 5.0, acc = acc)
