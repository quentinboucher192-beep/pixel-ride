package fr.pixelride.core

import fr.pixelride.core.json.PixelJson
import kotlinx.serialization.json.JsonElement

object TestUtil {
    fun resource(path: String): String =
        requireNotNull(TestUtil::class.java.classLoader.getResource(path)) { "Ressource absente : $path" }.readText()

    fun json(path: String): JsonElement = PixelJson.parseToJsonElement(resource(path))
}
