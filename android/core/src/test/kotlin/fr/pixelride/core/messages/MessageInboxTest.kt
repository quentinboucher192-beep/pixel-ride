package fr.pixelride.core.messages

import fr.pixelride.core.model.ChatMessage
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageInboxTest {
    private val store = InMemoryInboxStore()
    private val notified = mutableListOf<ChatMessage>()
    private val acks = mutableListOf<String>()
    private var ackWorks = true
    private val inbox = MessageInbox(
        store = store,
        notifier = { _, m -> notified += m },
        acker = { id -> acks += id; ackWorks },
        clock = { 42L },
    )

    private fun msg(id: String, text: String = "ALLEZ !", fromRider: Boolean = false, deliveredAt: Long? = null) =
        ChatMessage(id = id, author = "Julie", text = text, fromRider = fromRider, createdAt = 1000, deliveredAt = deliveredAt)

    @Test
    fun `une seule notification par message, WebSocket et secours confondus`() = runBlocking {
        assertTrue(inbox.onMessage("s", msg("m_1")))
        // Le même message revient dans la réponse d'un lot avant que l'accusé soit enregistré.
        assertEquals(1, inbox.onMessages("s", listOf(msg("m_1"), msg("m_2", "Courage"))))
        assertEquals(listOf("m_1", "m_2"), notified.map { it.id })
        // Accusé renvoyé pour le doublon (le serveur ne l'avait pas encore reçu).
        assertEquals(listOf("m_1", "m_1", "m_2"), acks)
        assertEquals(42L, store.entries["m_1"]!!.ackedAt)
    }

    @Test
    fun `dedoublonnage persistant apres redemarrage`() = runBlocking {
        inbox.onMessage("s", msg("m_1"))
        // Nouvelle instance (service relancé) avec le même stockage : pas de seconde notification.
        val other = MessageInbox(store, { _, m -> notified += m }, { true })
        assertFalse(other.onMessage("s", msg("m_1")))
        assertEquals(1, notified.size)
    }

    @Test
    fun `accuse en echec garde le message non acquitte`() = runBlocking {
        ackWorks = false
        inbox.onMessage("s", msg("m_1"))
        assertNull(store.entries["m_1"]!!.ackedAt)
        ackWorks = true
        inbox.onMessage("s", msg("m_1"))
        assertEquals(1, notified.size)
        assertEquals(42L, store.entries["m_1"]!!.ackedAt)
    }

    @Test
    fun `message deja delivre et reponses du cycliste`() = runBlocking {
        inbox.onMessage("s", msg("m_1"))
        acks.clear()
        inbox.onMessage("s", msg("m_1", deliveredAt = 99))
        assertTrue(acks.isEmpty())
        assertTrue(inbox.onMessage("s", msg("m_9", "Merci !", fromRider = true)))
        assertEquals(1, notified.size)
        assertTrue(acks.isEmpty())
        assertTrue(store.entries.containsKey("m_9"))
    }

    @Test
    fun `ordre chronologique des messages du secours`() = runBlocking {
        val late = msg("m_2").copy(createdAt = 2000)
        val early = msg("m_1").copy(createdAt = 1000)
        inbox.onMessages("s", listOf(late, early))
        assertEquals(listOf("m_1", "m_2"), notified.map { it.id })
    }

    @Test
    fun `reponses rapides et reponse libre`() {
        assertEquals(listOf("👍", "Merci !", "À fond !"), QuickReplies.ALL)
        assertEquals("Bien reçu", QuickReplies.sanitize("  Bien \n reçu  "))
        assertNull(QuickReplies.sanitize("   "))
        assertEquals(140, QuickReplies.sanitize("x".repeat(300))!!.length)
        val emojis = "👍".repeat(150)
        assertEquals(140, QuickReplies.sanitize(emojis)!!.codePointCount(0, QuickReplies.sanitize(emojis)!!.length))
    }
}
