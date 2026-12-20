package fr.pixelride.app.data.db

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey
import fr.pixelride.core.model.ChatMessage
import fr.pixelride.core.model.TrackPoint

/** Point en attente d'envoi (supprimé une fois confirmé par le serveur). */
@Entity(tableName = "outbox_points", primaryKeys = ["sessionId", "t"])
data class PointEntity(
    val sessionId: String,
    val t: Long,
    val lat: Double,
    val lon: Double,
    val ele: Double?,
    val spd: Double?,
    val acc: Double?,
    val brg: Double?,
    val bat: Int?,
) {
    fun toPoint() = TrackPoint(t = t, lat = lat, lon = lon, ele = ele, spd = spd, acc = acc, brg = brg, bat = bat)

    companion object {
        fun from(sessionId: String, p: TrackPoint) = PointEntity(sessionId, p.t, p.lat, p.lon, p.ele, p.spd, p.acc, p.brg, p.bat)
    }
}

/** Commande pause / reprise / arrêt en attente d'envoi. */
@Entity(tableName = "outbox_controls", indices = [Index("sessionId")])
data class ControlEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val sessionId: String,
    val type: String,
    val t: Long,
)

/** Message reçu (ou réponse envoyée) : historique et dédoublonnage par identifiant. */
@Entity(tableName = "messages", indices = [Index("sessionId")])
data class MessageEntity(
    @PrimaryKey val id: String,
    val sessionId: String,
    val author: String,
    val text: String,
    val fromRider: Boolean,
    val createdAt: Long,
    val receivedAt: Long,
    val ackedAt: Long? = null,
) {
    companion object {
        fun from(sessionId: String, m: ChatMessage, receivedAt: Long) =
            MessageEntity(m.id, sessionId, m.author, displayText(m), m.fromRider, m.createdAt, receivedAt, null)

        /** Texte affiché : une photo ou une vidéo est signalée par 📷 ou 🎬 devant sa légende. */
        fun displayText(m: ChatMessage): String {
            val media = m.media ?: return m.text
            val icon = if (media.isVideo) "🎬" else "📷"
            return "$icon ${m.text.ifBlank { if (media.isVideo) "vidéo" else "photo" }}"
        }
    }
}

/** Réponse du cycliste en attente d'envoi (réseau absent). */
@Entity(tableName = "pending_replies")
data class ReplyEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val sessionId: String,
    val text: String,
    val createdAt: Long,
)

/** Sortie de l'historique local. */
@Entity(tableName = "rides")
data class RideEntity(
    @PrimaryKey val sessionId: String,
    val routeId: String,
    val routeName: String,
    val shareUrl: String,
    val startedAt: Long,
    val endedAt: Long? = null,
    /** live, finishing, finished, closed */
    val status: String = "live",
    val distM: Double = 0.0,
    val elapsedS: Double = 0.0,
    val movingS: Double = 0.0,
    val pauseS: Double = 0.0,
    val pauseCount: Int = 0,
    val gainM: Double = 0.0,
    val avgMovingKmh: Double = 0.0,
    val maxSpeedKmh: Double = 0.0,
    val messagesCount: Int = 0,
    val arrived: Boolean = false,
    val pointsRecorded: Int = 0,
)
