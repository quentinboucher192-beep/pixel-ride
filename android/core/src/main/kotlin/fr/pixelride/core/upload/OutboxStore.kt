package fr.pixelride.core.upload

import fr.pixelride.core.model.TrackPoint
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Commande à transmettre au serveur, dans l'ordre chronologique avec les points. */
enum class ControlType { PAUSE, RESUME, STOP }

data class PendingControl(
    val id: Long,
    val sessionId: String,
    val type: ControlType,
    /** Heure de la commande (ms). */
    val t: Long,
)

/**
 * Tampon persistant des points et commandes non encore confirmés par le serveur.
 * Implémenté avec Room dans l'application, en mémoire pour les tests.
 */
interface OutboxStore {
    /** Ajoute un point ; un point de même heure pour la même session est ignoré. */
    suspend fun addPoint(sessionId: String, point: TrackPoint)

    /** Points les plus anciens (heures croissantes), au plus [limit], d'heure <= [upToT] si non nul. */
    suspend fun pendingPoints(sessionId: String, upToT: Long?, limit: Int): List<TrackPoint>

    /** Supprime les points d'heure <= [t]. */
    suspend fun deletePointsUpTo(sessionId: String, t: Long)

    suspend fun countPoints(sessionId: String): Int

    /** Heure du dernier point en attente (null si vide). */
    suspend fun lastPointTime(sessionId: String): Long?

    suspend fun addControl(sessionId: String, type: ControlType, t: Long)

    /** Commande la plus ancienne en attente. */
    suspend fun firstControl(sessionId: String): PendingControl?

    /** Toutes les commandes en attente de la session, dans l'ordre d'envoi. */
    suspend fun controls(sessionId: String): List<PendingControl>

    suspend fun deleteControl(id: Long)

    suspend fun countControls(sessionId: String): Int

    /** Vide tout ce qui concerne la session. */
    suspend fun clear(sessionId: String)
}

/** Implémentation en mémoire (tests, simulateur). */
class InMemoryOutboxStore : OutboxStore {
    private val mutex = Mutex()
    private val points = mutableMapOf<String, java.util.TreeMap<Long, TrackPoint>>()
    private val controls = mutableListOf<PendingControl>()
    private var nextId = 1L

    override suspend fun addPoint(sessionId: String, point: TrackPoint) = mutex.withLock {
        points.getOrPut(sessionId) { java.util.TreeMap() }.putIfAbsent(point.t, point)
        Unit
    }

    override suspend fun pendingPoints(sessionId: String, upToT: Long?, limit: Int): List<TrackPoint> = mutex.withLock {
        val map = points[sessionId] ?: return@withLock emptyList()
        val view = if (upToT != null) map.headMap(upToT, true) else map
        view.values.take(limit)
    }

    override suspend fun deletePointsUpTo(sessionId: String, t: Long) = mutex.withLock {
        points[sessionId]?.headMap(t, true)?.clear()
        Unit
    }

    override suspend fun countPoints(sessionId: String): Int = mutex.withLock { points[sessionId]?.size ?: 0 }

    override suspend fun lastPointTime(sessionId: String): Long? = mutex.withLock {
        points[sessionId]?.takeIf { it.isNotEmpty() }?.lastKey()
    }

    override suspend fun addControl(sessionId: String, type: ControlType, t: Long) = mutex.withLock {
        controls += PendingControl(nextId++, sessionId, type, t)
        Unit
    }

    override suspend fun firstControl(sessionId: String): PendingControl? = controls(sessionId).firstOrNull()

    override suspend fun controls(sessionId: String): List<PendingControl> = mutex.withLock {
        controls.filter { it.sessionId == sessionId }.sortedWith(compareBy<PendingControl> { it.t }.thenBy { it.id })
    }

    override suspend fun deleteControl(id: Long) = mutex.withLock {
        controls.removeAll { it.id == id }
        Unit
    }

    override suspend fun countControls(sessionId: String): Int = mutex.withLock { controls.count { it.sessionId == sessionId } }

    override suspend fun clear(sessionId: String) = mutex.withLock {
        points.remove(sessionId)
        controls.removeAll { it.sessionId == sessionId }
        Unit
    }
}
