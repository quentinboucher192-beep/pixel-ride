package fr.pixelride.core.messages

import fr.pixelride.core.model.ApiLimits
import fr.pixelride.core.model.ChatMessage
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Réponses rapides proposées dans les notifications et dans l'application. */
object QuickReplies {
    val ALL: List<String> = listOf("👍", "Merci !", "À fond !")

    /** Nettoie une réponse libre : espaces superflus retirés, 140 caractères au plus. Null si vide. */
    fun sanitize(text: String): String? {
        val t = text.replace(Regex("\\s+"), " ").trim()
        if (t.isEmpty()) return null
        return if (t.codePointCount(0, t.length) <= ApiLimits.MAX_MESSAGE_LENGTH) {
            t
        } else {
            t.substring(0, t.offsetByCodePoints(0, ApiLimits.MAX_MESSAGE_LENGTH))
        }
    }
}

/** Stockage des messages reçus : sert d'historique et de mémoire pour le dédoublonnage. */
interface InboxStore {
    /** Enregistre le message s'il est inconnu ; renvoie vrai s'il est nouveau. */
    suspend fun insertIfNew(sessionId: String, message: ChatMessage, receivedAt: Long): Boolean

    /** Note que l'accusé de réception a été transmis. */
    suspend fun markAcked(messageId: String, at: Long)
}

/** Publie la notification d'un message (une notification par message). */
fun interface MessageNotifier {
    fun notify(sessionId: String, message: ChatMessage)
}

/** Envoie l'accusé de réception ; renvoie vrai s'il a pu être transmis. */
fun interface MessageAcker {
    suspend fun ack(messageId: String): Boolean
}

/**
 * Point d'entrée unique des messages des amis, qu'ils arrivent par le WebSocket ou dans la réponse
 * d'un lot de points. Chaque message (identifié par `id`) ne produit qu'**une** notification ;
 * l'accusé de réception est envoyé à chaque réception tant que le serveur renvoie le message
 * (le serveur ne le renvoie plus une fois l'accusé enregistré).
 */
class MessageInbox(
    private val store: InboxStore,
    private val notifier: MessageNotifier,
    private val acker: MessageAcker,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val mutex = Mutex()

    /** Mémoire rapide des identifiants déjà vus (le stockage reste la référence). */
    private val seen = object : LinkedHashMap<String, Boolean>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?): Boolean = size > 500
    }

    /** Traite un message ; renvoie vrai s'il était nouveau (et a donc été notifié). */
    suspend fun onMessage(sessionId: String, message: ChatMessage): Boolean {
        val isNew = mutex.withLock {
            if (seen.containsKey(message.id)) {
                false
            } else {
                val inserted = store.insertIfNew(sessionId, message, clock())
                seen[message.id] = true
                inserted
            }
        }
        if (message.fromRider) return isNew // mes propres réponses : historique seulement
        if (isNew) notifier.notify(sessionId, message)
        if (message.deliveredAt == null || isNew) {
            if (runCatching { acker.ack(message.id) }.getOrDefault(false)) store.markAcked(message.id, clock())
        }
        return isNew
    }

    suspend fun onMessages(sessionId: String, messages: List<ChatMessage>): Int {
        var count = 0
        for (m in messages.sortedBy { it.createdAt }) if (onMessage(sessionId, m)) count++
        return count
    }
}

/** Implémentation en mémoire (tests). */
class InMemoryInboxStore : InboxStore {
    data class Entry(val sessionId: String, val message: ChatMessage, val receivedAt: Long, var ackedAt: Long? = null)

    private val mutex = Mutex()
    val entries = LinkedHashMap<String, Entry>()

    override suspend fun insertIfNew(sessionId: String, message: ChatMessage, receivedAt: Long): Boolean = mutex.withLock {
        if (entries.containsKey(message.id)) return@withLock false
        entries[message.id] = Entry(sessionId, message, receivedAt)
        true
    }

    override suspend fun markAcked(messageId: String, at: Long) = mutex.withLock {
        entries[messageId]?.ackedAt = at
        Unit
    }
}
