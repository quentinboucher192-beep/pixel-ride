package fr.pixelride.core

import fr.pixelride.core.api.ApiException
import fr.pixelride.core.api.CreateSessionResult
import fr.pixelride.core.api.PixelRideApi
import fr.pixelride.core.model.TrackPoint
import fr.pixelride.core.profile.RouteProfile
import fr.pixelride.core.ws.DeviceEvent
import fr.pixelride.core.ws.DeviceSocket
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Test de contrat contre un vrai serveur Que des watts (`wrangler dev`), ignoré par défaut.
 *
 * Il ne tourne que si PIXELRIDE_IT_URL et PIXELRIDE_IT_TOKEN sont définies et qu'au moins un parcours
 * existe, sans sortie en cours. Il déroule une sortie complète avec le vrai client de l'appli :
 * création, points, renvoi idempotent, message d'un spectateur reçu par WebSocket et dans la réponse
 * aux points, accusé de réception, réponse du cycliste, pause, reprise, arrêt.
 *
 *   PIXELRIDE_IT_URL=http://127.0.0.1:8787 PIXELRIDE_IT_TOKEN=… ./gradlew :core:test --tests '*LiveServerContractTest' --rerun
 */
class LiveServerContractTest {
    private val baseUrl = System.getenv("PIXELRIDE_IT_URL")?.takeIf { it.isNotBlank() }
    private val token = System.getenv("PIXELRIDE_IT_TOKEN")?.takeIf { it.isNotBlank() }

    @Test
    fun `sortie complete contre le serveur`() = runBlocking {
        assumeTrue("PIXELRIDE_IT_URL / PIXELRIDE_IT_TOKEN absents : test de contrat ignoré", baseUrl != null && token != null)
        val api = PixelRideApi(baseUrl!!, token!!)

        assertTrue(api.ping().ok)
        val routes = api.routes()
        assumeTrue("aucun parcours sur le serveur", routes.isNotEmpty())
        val detail = api.route(routes.first().id)
        val profile = RouteProfile.decode(detail.profile)
        assertTrue(profile.totalDist > 2_500)

        val created = api.createSession(detail.route.id)
        assertTrue("création refusée : $created", created is CreateSessionResult.Started)
        val start = created as CreateSessionResult.Started
        assertFalse(start.alreadyRunning)
        val sessionId = start.response.session.id
        assertTrue(start.response.shareToken.length >= 16)
        val again = api.createSession(detail.route.id) as CreateSessionResult.Started
        assertTrue(again.alreadyRunning)
        assertEquals(sessionId, again.response.session.id)

        // 2 km à 21,6 km/h, un point par seconde, le dernier il y a 2 s.
        val now = System.currentTimeMillis()
        val points = (0..333).map { i ->
            val s = profile.at(i * 6.0)
            TrackPoint(t = now - (333 - i) * 1000L - 2000, lat = s.lat, lon = s.lon, ele = s.ele, spd = 6.0, acc = 5.0, bat = 80)
        }
        val first = api.sendPoints(sessionId, points.take(200))
        assertEquals(200, first.accepted)
        val second = api.sendPoints(sessionId, points.drop(200))
        assertEquals(134, second.accepted)
        assertEquals(points.last().t, second.ack)
        assertTrue("distance parcourue : ${second.stats?.distDoneM}", (second.stats?.distDoneM ?: 0.0) > 1_800)
        val replay = api.sendPoints(sessionId, points.drop(300))
        assertEquals("renvoi idempotent", 0, replay.accepted)

        // Un ami écrit sur le site.
        val http = OkHttpClient()
        val viewerPost = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/api/live/$sessionId/messages")
            .header("X-Live-Token", start.response.shareToken)
            .post("""{"author":"Ami","text":"ALLEZ !"}""".toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(viewerPost).execute().use { assertEquals(201, it.code) }

        // Le WebSocket de l'appareil le livre (messages en attente envoyés à la connexion).
        val events = LinkedBlockingQueue<DeviceEvent>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val socket = DeviceSocket(http, { api.webSocketRequest(sessionId) }, scope, object : DeviceSocket.Listener {
            override fun onEvent(event: DeviceEvent) {
                events.put(event)
            }
        })
        socket.start()
        try {
            val received = generateSequence { events.poll(10, TimeUnit.SECONDS) }
                .filterIsInstance<DeviceEvent.Message>()
                .firstOrNull() ?: throw AssertionError("aucun message reçu par WebSocket")
            assertEquals("ALLEZ !", received.message.text)
            assertEquals("Ami", received.message.author)

            // Secours : le message revient aussi dans la réponse aux points tant qu'il n'est pas acquitté.
            val t1 = points.last().t + 1000
            val withMsg = api.sendPoints(sessionId, listOf(points.last().copy(t = t1)))
            assertTrue(withMsg.messages.any { it.id == received.message.id })
            assertNotNull(api.ackMessage(received.message.id).deliveredAt)
            val afterAck = api.sendPoints(sessionId, listOf(points.last().copy(t = t1 + 1000)))
            assertTrue(afterAck.messages.none { it.id == received.message.id })

            val reply = api.sendMessage(sessionId, "Merci !")
            assertTrue(reply.fromRider)

            api.pause(sessionId, t1 + 1500)
            api.resume(sessionId, t1 + 1800)

            val stopped = api.stop(sessionId)
            assertEquals("finished", stopped.status)
            assertNotNull(stopped.summary)
            val end = generateSequence { events.poll(10, TimeUnit.SECONDS) }.firstOrNull { it is DeviceEvent.Stopped }
            assertNotNull("le WebSocket doit annoncer la fin", end)

            try {
                api.sendPoints(sessionId, listOf(points.last().copy(t = t1 + 5000)))
                fail("points acceptés après l'arrêt")
            } catch (e: ApiException.Http) {
                assertEquals(410, e.code)
            }
        } finally {
            socket.stop()
            scope.cancel()
        }
    }
}
