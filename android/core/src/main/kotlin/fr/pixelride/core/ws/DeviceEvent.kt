package fr.pixelride.core.ws

import fr.pixelride.core.json.PixelJson
import fr.pixelride.core.model.ChatMessage
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Messages du serveur vers l'appareil sur le WebSocket. */
sealed interface DeviceEvent {
    data class Hello(val sessionId: String) : DeviceEvent
    data class Message(val message: ChatMessage) : DeviceEvent

    /** La session a été arrêtée (par l'appareil ou par l'admin). */
    data object Stopped : DeviceEvent

    /** Réponse au texte « ping ». */
    data object Pong : DeviceEvent
    data class Unknown(val raw: String) : DeviceEvent

    companion object {
        fun parse(text: String): DeviceEvent {
            val trimmed = text.trim()
            if (trimmed == "pong") return Pong
            val obj: JsonObject = runCatching { PixelJson.parseToJsonElement(trimmed).jsonObject }.getOrNull()
                ?: return Unknown(text)
            return when (obj["type"]?.jsonPrimitive?.contentOrNull) {
                "hello" -> Hello(obj["sessionId"]?.jsonPrimitive?.contentOrNull.orEmpty())
                "message" -> obj["message"]
                    ?.let { runCatching { PixelJson.decodeFromJsonElement(ChatMessage.serializer(), it) }.getOrNull() }
                    ?.let { Message(it) }
                    ?: Unknown(text)
                "stopped" -> Stopped
                "pong" -> Pong
                else -> Unknown(text)
            }
        }

        /** Accusé de réception envoyé par l'appareil. */
        fun ackCommand(messageId: String): String =
            PixelJson.encodeToString(JsonObject.serializer(), JsonObject(mapOf(
                "type" to kotlinx.serialization.json.JsonPrimitive("ack"),
                "id" to kotlinx.serialization.json.JsonPrimitive(messageId),
            )))
    }
}
