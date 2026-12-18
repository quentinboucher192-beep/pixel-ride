package fr.pixelride.core.json

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import kotlin.math.roundToLong

/**
 * Configuration JSON commune : tolérante aux champs inconnus (le serveur peut en ajouter),
 * les `null` ne sont pas écrits (les champs facultatifs des points sont alors omis).
 */
val PixelJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
    encodeDefaults = true
}

/**
 * Entier long tolérant : le serveur (JavaScript) peut renvoyer une heure calculée avec une
 * partie décimale (ex. une heure d'arrivée estimée). On arrondit au lieu d'échouer.
 */
object LenientLongSerializer : KSerializer<Long> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("fr.pixelride.LenientLong", PrimitiveKind.LONG)

    override fun serialize(encoder: Encoder, value: Long) = encoder.encodeLong(value)

    override fun deserialize(decoder: Decoder): Long {
        if (decoder is JsonDecoder) {
            val element = decoder.decodeJsonElement()
            val primitive = element as? JsonPrimitive ?: throw SerializationException("Nombre attendu, reçu $element")
            primitive.longOrNull?.let { return it }
            primitive.doubleOrNull?.let { if (it.isFinite()) return it.roundToLong() }
            throw SerializationException("Nombre attendu, reçu ${primitive.content}")
        }
        return decoder.decodeLong()
    }
}
