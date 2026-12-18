package fr.pixelride.core.upload

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

@OptIn(ExperimentalCoroutinesApi::class)
class UploadLoopTest {
    private val sid = "s_1"

    @Test
    fun `envoi periodique, attente croissante apres echec, reveil immediat`() = runTest {
        val server = FakeRideServer()
        val store = InMemoryOutboxStore()
        val statuses = mutableListOf<UploadStatus>()
        val loop = UploadLoop(
            uploader = Uploader(server, store),
            sessionId = sid,
            intervalMs = { 5_000 },
            backoff = Backoff(initialMs = 2_000, maxMs = 60_000, jitter = 0.0, random = Random(1)),
            clock = { currentTime },
            onStatus = { statuses += it },
        )
        store.addPoint(sid, pt(1000))
        val job = async { loop.run() }
        runCurrent()
        assertEquals(1, server.received.size)

        // Réseau coupé : essais à +5 s (intervalle), puis +2 s, +4 s, +8 s.
        server.networkFailures = 3
        store.addPoint(sid, pt(2000))
        advanceTimeBy(5_001)
        assertEquals(1, statuses.last().consecutiveFailures)
        advanceTimeBy(2_001)
        assertEquals(2, statuses.last().consecutiveFailures)
        advanceTimeBy(4_001)
        assertEquals(3, statuses.last().consecutiveFailures)
        assertEquals(11_000L + 8_000L, statuses.last().nextRetryAt)
        // Le réseau revient : réveil immédiat sans attendre les 8 s.
        loop.wakeUp()
        runCurrent()
        assertEquals(2, server.received.size)
        assertEquals(null, statuses.last().lastError)

        // STOP : réveil, vidange, arrêt transmis, la boucle se termine.
        store.addPoint(sid, pt(3000))
        store.addControl(sid, ControlType.STOP, 3500)
        loop.wakeUp()
        val result = job.await()
        assertTrue(result is Uploader.Result.Drained && result.finished)
        assertEquals("stop", server.calls.last())
    }

    @Test
    fun `session close cote serveur termine la boucle`() = runTest {
        val server = FakeRideServer().apply { status = "finished" }
        val store = InMemoryOutboxStore()
        store.addPoint(sid, pt(1000))
        val loop = UploadLoop(Uploader(server, store), sid, intervalMs = { 5_000 }, clock = { currentTime })
        val r = loop.run()
        assertTrue(r is Uploader.Result.Failed && r.kind == Uploader.FailureKind.SESSION_CLOSED)
    }

    @Test
    fun `intervalle borne entre 2 et 30 s`() = runTest {
        val server = FakeRideServer()
        val store = InMemoryOutboxStore()
        val loop = UploadLoop(Uploader(server, store), sid, intervalMs = { 500 }, clock = { currentTime })
        val job = async { loop.run() }
        runCurrent()
        store.addPoint(sid, pt(1000))
        advanceTimeBy(1_500)
        assertEquals(0, server.received.size)
        advanceTimeBy(600)
        assertEquals(1, server.received.size)
        job.cancel()
    }
}
