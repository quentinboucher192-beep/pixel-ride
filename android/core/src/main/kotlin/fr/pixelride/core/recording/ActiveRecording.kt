package fr.pixelride.core.recording

import fr.pixelride.core.json.PixelJson
import kotlinx.serialization.Serializable

/**
 * État persistant de l'enregistrement en cours : permet au service de reprendre après avoir été
 * tué par le système (START_STICKY) ou après un redémarrage de l'application.
 */
@Serializable
data class ActiveRecording(
    val sessionId: String,
    val routeId: String,
    val routeName: String,
    val shareUrl: String = "",
    val startedAt: Long,
    /** Pause manuelle demandée par l'utilisateur (GPS arrêté). */
    val manualPause: Boolean = false,
    /** STOP demandé : il ne reste qu'à vider le tampon puis transmettre l'arrêt. */
    val stopRequested: Boolean = false,
) {
    fun toJson(): String = PixelJson.encodeToString(serializer(), this)

    companion object {
        fun fromJson(json: String?): ActiveRecording? =
            json?.takeIf { it.isNotBlank() }?.let { runCatching { PixelJson.decodeFromString(serializer(), it) }.getOrNull() }
    }
}

/** Textes de partage du lien du direct. */
object ShareText {
    fun subject(routeName: String): String = "Que des watts — $routeName en direct"

    fun body(routeName: String, url: String): String =
        "Je roule en direct sur « $routeName » ! Suivez-moi et envoyez-moi des messages ici : $url"
}
