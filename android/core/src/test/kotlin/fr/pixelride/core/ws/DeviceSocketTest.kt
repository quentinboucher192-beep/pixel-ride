package fr.pixelride.core.ws

import fr.pixelride.core.api.PixelRideApi
import fr.pixelride.core.upload.Backoff
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class DeviceSocketTest {
    private lateinit var server: MockWebServer
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val events = LinkedBlockingQueue<DeviceEvent>()
    private val serverReceived = LinkedBlockingQueue<String>()
    private val connections = LinkedBlockingQueue<Boolean>()
    private val failures = LinkedBlockingQueue<Int>()

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        scope.cancel()
        server.shutdown()
    }

    private fun upgrade(onOpen: (WebSocket) -> Unit, onText: (WebSocket, String) -> Unit = { _, _ -> }) =
        MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = onOpen(webSocket)
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text == "ping") webSocket.send("pong") else serverReceived.add(text)
                onText(webSocket, text)
            }
        })

    private fun socket(pingMs: Long = 200): DeviceSocket {
        val api = PixelRideApi(server.url("/").toString(), "jeton", OkHttpClient())
        return DeviceSocket(
            client = api.httpClient,
            requestFactory = { api.webSocketRequest("s_1") },
            scope = scope,
            listener = object : DeviceSocket.Listener {
                override fun onEvent(event: DeviceEvent) {
                    if (event != DeviceEvent.Pong) events.add(event)
                }

                override fun onConnectionChanged(connected: Boolean) {
                    connections.add(connected)
                }

                override fun onConnectFailure(code: Int?, error: Throwable?) {
                    failures.add(code ?: -1)
                }
            },
            backoff = Backoff(initialMs = 50, maxMs = 200, jitter = 0.0),
            pingIntervalMs = pingMs,
            staleAfterMs = 5_000,
        )
    }

    @Test
    fun `messages recus, accuse envoye, reconnexion automatique puis arret`() {
        // 1re connexion : bonjour + un message ; à la réception de l'accusé, le serveur coupe.
        server.enqueue(
            upgrade(
                onOpen = { ws ->
                    ws.send("""{"type":"hello","sessionId":"s_1"}""")
                    ws.send("""{"type":"message","message":{"id":"m_1","author":"Julie","text":"ALLEZ !","fromRider":false,"createdAt":1,"deliveredAt":null}}""")
                },
                onText = { ws, text -> if (text.contains("ack")) ws.close(1001, "redémarrage") },
            ),
        )
        // 2e connexion : la session est arrêtée.
        server.enqueue(upgrade(onOpen = { ws -> ws.send("""{"type":"stopped"}""") }))

        val socket = socket()
        socket.start()
        assertEquals(DeviceEvent.Hello("s_1"), events.poll(5, TimeUnit.SECONDS))
        assertEquals("m_1", (events.poll(5, TimeUnit.SECONDS) as DeviceEvent.Message).message.id)
        assertEquals(true, connections.poll(5, TimeUnit.SECONDS))
        assertTrue(socket.sendAck("m_1"))
        assertEquals("""{"type":"ack","id":"m_1"}""", serverReceived.poll(5, TimeUnit.SECONDS))

        val first = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("/api/device/sessions/s_1/ws", first.path)
        assertEquals("Bearer jeton", first.getHeader("Authorization"))

        // Fermeture par le serveur → déconnexion → reconnexion → « stopped ».
        assertEquals(false, connections.poll(5, TimeUnit.SECONDS))
        assertEquals(DeviceEvent.Stopped, events.poll(5, TimeUnit.SECONDS))
        assertEquals("Bearer jeton", server.takeRequest(5, TimeUnit.SECONDS)!!.getHeader("Authorization"))
        Thread.sleep(600)
        assertEquals(2, server.requestCount) // plus de reconnexion après « stopped »
        socket.stop()
        assertFalse(socket.isConnected)
        assertFalse(socket.sendAck("m_2"))
    }

    @Test
    fun `refus 401 puis nouvel essai avec attente croissante`() {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"Jeton invalide"}"""))
        server.enqueue(upgrade(onOpen = { ws -> ws.send("""{"type":"hello","sessionId":"s_1"}""") }))
        val socket = socket()
        socket.start()
        assertEquals(401, failures.poll(5, TimeUnit.SECONDS))
        // Après un 401, attente maximale (200 ms ici) puis nouvel essai réussi.
        assertEquals(DeviceEvent.Hello("s_1"), events.poll(5, TimeUnit.SECONDS))
        socket.stop()
    }

    @Test
    fun `ping applicatif periodique`() {
        val pings = LinkedBlockingQueue<String>()
        server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                pings.add(text)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }
        }))
        val socket = socket(pingMs = 100)
        socket.start()
        assertEquals("ping", pings.poll(5, TimeUnit.SECONDS))
        assertEquals("ping", pings.poll(5, TimeUnit.SECONDS))
        socket.stop()
    }
}
