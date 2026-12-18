package fr.pixelride.core.upload

import fr.pixelride.core.api.ApiException
import fr.pixelride.core.model.PointsResponse
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UploaderTest {
    private val sid = "s_1"
    private val server = FakeRideServer()
    private val store = InMemoryOutboxStore()
    private val uploader = Uploader(server, store)

    private suspend fun addPoints(range: LongRange) = range.forEach { store.addPoint(sid, pt(it * 1000)) }

    @Test
    fun `lots de 1000 points au plus, dans l'ordre, tampon vide apres ack`() = runBlocking {
        addPoints(1L..2500L)
        val responses = mutableListOf<PointsResponse>()
        val r = uploader.drain(sid, object : Uploader.Listener {
            override suspend fun onPointsResponse(sessionId: String, response: PointsResponse, sentCount: Int) {
                responses += response
            }
        })
        assertEquals(Uploader.Result.Drained(2500, finished = false), r)
        assertEquals(listOf(1000, 1000, 500), server.batchSizes)
        assertEquals((1L..2500L).map { it * 1000 }, server.received.map { it.t })
        assertEquals(0, store.countPoints(sid))
        assertEquals(2_500_000L, responses.last().ack)
    }

    @Test
    fun `coupure reseau puis rattrapage sans perte ni doublon`() = runBlocking {
        addPoints(1L..10L)
        assertEquals(Uploader.Result.Drained(10, false), uploader.drain(sid))
        // Deux minutes sans réseau : 120 points s'accumulent, trois essais échouent.
        addPoints(11L..130L)
        server.networkFailures = 3
        repeat(3) {
            val r = uploader.drain(sid)
            assertTrue(r is Uploader.Result.Failed && r.kind == Uploader.FailureKind.TRANSIENT)
        }
        assertEquals(120, store.countPoints(sid))
        addPoints(131L..135L)
        assertEquals(Uploader.Result.Drained(125, false), uploader.drain(sid))
        assertEquals((1L..135L).map { it * 1000 }, server.received.map { it.t })
        assertEquals(0, store.countPoints(sid))
    }

    @Test
    fun `reponse perdue puis renvoi idempotent`() = runBlocking {
        addPoints(1L..5L)
        // Le serveur a reçu le lot mais la réponse s'est perdue : on renvoie, il ignore les doublons.
        server.sendPoints(sid, store.pendingPoints(sid, null, 1000))
        assertEquals(Uploader.Result.Drained(5, false), uploader.drain(sid))
        assertEquals(5, server.received.size)
    }

    @Test
    fun `point rejete en fin de lot retire du tampon`() = runBlocking {
        addPoints(1L..3L)
        store.addPoint(sid, pt(4000, acc = 150.0))
        uploader.drain(sid)
        assertEquals(0, store.countPoints(sid))
        assertEquals(1, server.batchSizes.size)
        assertEquals(3, server.received.size)
    }

    @Test
    fun `pause et reprise transmises a leur place chronologique`() = runBlocking {
        addPoints(1L..3L)
        store.addControl(sid, ControlType.PAUSE, 3500)
        addPoints(10L..11L)
        store.addControl(sid, ControlType.RESUME, 9500)
        val r = uploader.drain(sid)
        assertEquals(Uploader.Result.Drained(5, false), r)
        assertEquals(listOf("points(1000..3000)", "pause(3500)", "resume(9500)", "points(10000..11000)"), server.calls)
        assertEquals(0, store.countControls(sid))
    }

    @Test
    fun `pause deja prise en compte (409) ignoree`() = runBlocking {
        server.status = "paused"
        store.addControl(sid, ControlType.PAUSE, 1000)
        var seen: Uploader.ControlOutcome? = null
        val r = uploader.drain(sid, object : Uploader.Listener {
            override suspend fun onControlDone(sessionId: String, control: PendingControl, outcome: Uploader.ControlOutcome) {
                seen = outcome
            }
        })
        assertEquals(Uploader.Result.Drained(0, false), r)
        assertTrue(seen is Uploader.ControlOutcome.Skipped)
        assertEquals(0, store.countControls(sid))
    }

    @Test
    fun `stop vide le tampon puis transmet l'arret`() = runBlocking {
        addPoints(1L..1500L)
        store.addControl(sid, ControlType.STOP, 1_500_500)
        val r = uploader.drain(sid)
        assertTrue(r is Uploader.Result.Drained && r.finished)
        assertNotNull((r as Uploader.Result.Drained).stopResponse)
        assertEquals("stop", server.calls.last())
        assertEquals(1500, server.received.size)
        assertEquals(0, store.countPoints(sid))
    }

    @Test
    fun `stop sans reseau reessaye plus tard`() = runBlocking {
        addPoints(1L..3L)
        store.addControl(sid, ControlType.STOP, 5000)
        server.networkFailures = 1
        assertTrue(uploader.drain(sid) is Uploader.Result.Failed)
        assertEquals(3, store.countPoints(sid))
        assertEquals(1, store.countControls(sid))
        val r = uploader.drain(sid)
        assertTrue(r is Uploader.Result.Drained && r.finished)
    }

    @Test
    fun `stop sur une session deja terminee`() = runBlocking {
        server.status = "finished"
        addPoints(1L..3L)
        store.addControl(sid, ControlType.STOP, 5000)
        val r = uploader.drain(sid)
        assertTrue(r is Uploader.Result.Drained && r.finished)
        assertEquals(0, store.countPoints(sid))
    }

    @Test
    fun `session close cote serveur sans stop demande`() = runBlocking {
        server.status = "finished"
        addPoints(1L..3L)
        val r = uploader.drain(sid) as Uploader.Result.Failed
        assertEquals(Uploader.FailureKind.SESSION_CLOSED, r.kind)
        assertEquals(3, store.countPoints(sid))
    }

    @Test
    fun `413 reduit la taille des lots`() = runBlocking {
        server.maxBatch = 300
        addPoints(1L..1000L)
        assertEquals(Uploader.Result.Drained(1000, false), uploader.drain(sid))
        assertEquals(1000, server.received.size)
        // 1000 puis 500 refusés (413), ensuite des lots de 250 sans nouvel échec.
        assertEquals(listOf(1000, 500, 250, 250, 250, 250), server.batchSizes)
        assertEquals(250, uploader.currentBatchSize)
    }

    @Test
    fun `400 isole et abandonne le point fautif`() = runBlocking {
        addPoints(1L..40L)
        server.poisonTimes += 17_000
        var dropped = 0
        val r = uploader.drain(sid, object : Uploader.Listener {
            override suspend fun onPointsDropped(sessionId: String, count: Int, error: ApiException) {
                dropped += count
            }
        })
        assertEquals(Uploader.Result.Drained(39, false), r)
        assertEquals(1, dropped)
        assertEquals((1L..40L).filter { it != 17L }.map { it * 1000 }, server.received.map { it.t })
    }

    @Test
    fun `jeton refuse conserve les points`() = runBlocking {
        addPoints(1L..3L)
        server.httpFailures += 401
        val r = uploader.drain(sid) as Uploader.Result.Failed
        assertEquals(Uploader.FailureKind.AUTH, r.kind)
        assertEquals(3, store.countPoints(sid))
    }

    @Test
    fun `429 transmet le delai Retry-After`() = runBlocking {
        addPoints(1L..3L)
        val err = ApiException.Http(429, "Trop de requêtes", null, retryAfterS = 12)
        val r = Uploader.Result.Failed(err, Uploader.FailureKind.TRANSIENT, 0)
        assertEquals(12_000L, r.retryAfterMs)
    }
}
