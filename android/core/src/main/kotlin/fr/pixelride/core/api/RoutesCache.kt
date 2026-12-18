package fr.pixelride.core.api

import fr.pixelride.core.json.PixelJson
import fr.pixelride.core.model.RouteDetail
import fr.pixelride.core.model.RouteSummary
import kotlinx.serialization.Serializable

/** Copie locale de la liste des parcours (consultable hors ligne). */
@Serializable
data class RoutesCache(val savedAt: Long, val routes: List<RouteSummary>) {
    fun toJson(): String = PixelJson.encodeToString(serializer(), this)

    companion object {
        fun fromJson(json: String?): RoutesCache? =
            json?.let { runCatching { PixelJson.decodeFromString(serializer(), it) }.getOrNull() }
    }
}

/** Copie locale du détail d'un parcours. */
@Serializable
data class RouteDetailCache(val savedAt: Long, val detail: RouteDetail) {
    fun toJson(): String = PixelJson.encodeToString(serializer(), this)

    companion object {
        fun fromJson(json: String?): RouteDetailCache? =
            json?.let { runCatching { PixelJson.decodeFromString(serializer(), it) }.getOrNull() }
    }
}
