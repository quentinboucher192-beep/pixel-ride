package fr.pixelride.core.ws

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceEventTest {
    @Test
    fun lecture() {
        assertEquals(DeviceEvent.Hello("s_1"), DeviceEvent.parse("""{"type":"hello","sessionId":"s_1"}"""))
        val m = DeviceEvent.parse("""{"type":"message","message":{"id":"m_1","author":"Julie","text":"ALLEZ !","fromRider":false,"createdAt":1781000000000,"deliveredAt":null}}""")
        assertEquals("ALLEZ !", (m as DeviceEvent.Message).message.text)
        assertEquals(DeviceEvent.Stopped, DeviceEvent.parse("""{"type":"stopped"}"""))
        assertEquals(DeviceEvent.Pong, DeviceEvent.parse("pong"))
        assertTrue(DeviceEvent.parse("""{"type":"inconnu"}""") is DeviceEvent.Unknown)
        assertTrue(DeviceEvent.parse("""{"type":"message","message":{}}""") is DeviceEvent.Unknown)
        assertTrue(DeviceEvent.parse("n'importe quoi") is DeviceEvent.Unknown)
    }

    @Test
    fun accuse() {
        assertEquals("""{"type":"ack","id":"m_1"}""", DeviceEvent.ackCommand("m_1"))
    }
}
