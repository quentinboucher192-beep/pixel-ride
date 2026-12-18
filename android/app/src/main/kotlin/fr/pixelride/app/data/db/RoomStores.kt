package fr.pixelride.app.data.db

import fr.pixelride.core.messages.InboxStore
import fr.pixelride.core.model.ChatMessage
import fr.pixelride.core.model.TrackPoint
import fr.pixelride.core.upload.ControlType
import fr.pixelride.core.upload.OutboxStore
import fr.pixelride.core.upload.PendingControl

/** Tampon d'envoi persistant (Room) : survit à l'arrêt de l'appli et au redémarrage du téléphone. */
class RoomOutboxStore(private val dao: OutboxDao) : OutboxStore {
    override suspend fun addPoint(sessionId: String, point: TrackPoint) {
        dao.insertPoint(PointEntity.from(sessionId, point))
    }

    override suspend fun pendingPoints(sessionId: String, upToT: Long?, limit: Int): List<TrackPoint> =
        (if (upToT == null) dao.points(sessionId, limit) else dao.pointsUpTo(sessionId, upToT, limit)).map { it.toPoint() }

    override suspend fun deletePointsUpTo(sessionId: String, t: Long) = dao.deletePointsUpTo(sessionId, t)

    override suspend fun countPoints(sessionId: String): Int = dao.countPoints(sessionId)

    override suspend fun lastPointTime(sessionId: String): Long? = dao.lastPointTime(sessionId)

    override suspend fun addControl(sessionId: String, type: ControlType, t: Long) {
        dao.insertControl(ControlEntity(sessionId = sessionId, type = type.name, t = t))
    }

    override suspend fun firstControl(sessionId: String): PendingControl? = controls(sessionId).firstOrNull()

    override suspend fun controls(sessionId: String): List<PendingControl> = dao.controls(sessionId).mapNotNull { c ->
        val type = runCatching { ControlType.valueOf(c.type) }.getOrNull() ?: return@mapNotNull null
        PendingControl(c.id, c.sessionId, type, c.t)
    }

    override suspend fun deleteControl(id: Long) = dao.deleteControl(id)

    override suspend fun countControls(sessionId: String): Int = dao.countControls(sessionId)

    override suspend fun clear(sessionId: String) {
        dao.clearPoints(sessionId)
        dao.clearControls(sessionId)
    }
}

/** Messages reçus (Room) : la clé primaire `id` garantit une seule notification par message. */
class RoomInboxStore(private val dao: MessageDao) : InboxStore {
    override suspend fun insertIfNew(sessionId: String, message: ChatMessage, receivedAt: Long): Boolean =
        dao.insert(MessageEntity.from(sessionId, message, receivedAt)) != -1L

    override suspend fun markAcked(messageId: String, at: Long) = dao.markAcked(messageId, at)
}
