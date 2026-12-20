package fr.pixelride.core.api

import fr.pixelride.core.json.PixelJson
import fr.pixelride.core.model.PointsRequest
import fr.pixelride.core.model.TrackPoint
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit

class PixelRideApiTest {
    private lateinit var server: MockWebServer
    private lateinit var api: PixelRideApi

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val client = OkHttpClient.Builder().readTimeout(2, TimeUnit.SECONDS).build()
        api = PixelRideApi(server.url("/").toString(), "jeton-secret", client)
    }

    @After
    fun tearDown() = server.shutdown()

    private fun json(code: Int, body: String) = MockResponse().setResponseCode(code)
        .setHeader("Content-Type", "application/json").setBody(body)

    @Test
    fun `ping envoie le jeton et lit la reponse`() = runBlocking {
        server.enqueue(json(200, """{"ok":true,"name":"Que des watts","time":1781000000000}"""))
        val r = api.ping()
        assertTrue(r.ok)
        assertEquals("Que des watts", r.name)
        val req = server.takeRequest()
        assertEquals("GET", req.method)
        assertEquals("/api/device/ping", req.path)
        assertEquals("Bearer jeton-secret", req.getHeader("Authorization"))
    }

    @Test
    fun `personne du telephone et poids`() = runBlocking {
        // Ancien serveur : pas de personne dans le ping.
        server.enqueue(json(200, """{"ok":true,"name":"Que des watts","time":1}"""))
        assertEquals(null, api.ping().athlete)
        server.takeRequest()

        server.enqueue(json(200, """{"athlete":{"id":"main","slug":"moi","name":"Quentin","color":"#ffcc33","main":true},"massKg":72.5,"pageUrl":"https://velo.test/p/moi"}"""))
        val me = api.me()
        assertEquals("Quentin", me.athlete?.name)
        assertTrue(me.athlete!!.main)
        assertEquals(72.5, me.massKg, 0.0)
        assertEquals("https://velo.test/p/moi", me.pageUrl)
        assertEquals("/api/device/me", server.takeRequest().path)

        server.enqueue(json(200, """{"athlete":{"id":"main","slug":"moi","name":"Quentin"},"massKg":80,"pageUrl":"https://velo.test/p/moi"}"""))
        assertEquals(80.0, api.setMass(80.0).massKg, 0.0)
        val put = server.takeRequest()
        assertEquals("PUT", put.method)
        assertEquals("/api/device/me", put.path)
        assertEquals("""{"massKg":80.0}""", put.body.readUtf8())
    }

    @Test
    fun `parcours et detail`() = runBlocking {
        server.enqueue(json(200, """{"routes":[{"id":"r_1","slug":"a","name":"A","distanceM":1000,"gainM":10,"lossM":10,"stars":1,"bbox":[1,2,3,4],"updatedAt":5}]}"""))
        server.enqueue(json(200, """{"route":{"id":"r/1","name":"A"},"profile":{"v":1,"step":10,"d":[0,100],"la":[4500000,1],"lo":[500000,1],"e":[1000,5],"s":[0,1]},
            "checkpoints":[{"id":"c","name":"Sommet","kind":"sommet","lat":45,"lon":5,"distM":5,"note":""}],
            "segments":[{"id":"s","name":"Col","kind":"montee","color":"#f00","startM":0,"endM":10,"gainM":0.5,"avgGrade":5,"maxGrade":6}]}"""))
        assertEquals("A", api.routes().single().name)
        val d = api.route("r/1")
        assertEquals("Sommet", d.checkpoints.single().name)
        assertEquals(listOf(0L, 100L), d.profile.d)
        server.takeRequest()
        assertEquals("/api/device/routes/r%2F1", server.takeRequest().path)
    }

    @Test
    fun `session en cours absente`() = runBlocking {
        server.enqueue(json(200, """{"session":null}"""))
        val r = api.currentSession()
        assertNull(r.session)
        assertEquals("/api/device/session", server.takeRequest().path)
    }

    @Test
    fun `creation de session 201, 200 et 409`() = runBlocking {
        val session = """{"id":"s_1","routeId":"r_1","routeSlug":"a","routeName":"A","status":"live","startedAt":1,"endedAt":null}"""
        server.enqueue(json(201, """{"session":$session,"shareUrl":"https://v/live/s_1?k=t","shareToken":"t"}"""))
        server.enqueue(json(200, """{"session":$session,"shareUrl":"https://v/live/s_1?k=t","shareToken":"t"}"""))
        server.enqueue(json(409, """{"error":"Une session est déjà en cours sur un autre parcours.","session":${session.replace("r_1", "r_9")}}"""))

        val created = api.createSession("r_1") as CreateSessionResult.Started
        assertFalse(created.alreadyRunning)
        assertEquals("https://v/live/s_1?k=t", created.response.shareUrl)
        val again = api.createSession("r_1") as CreateSessionResult.Started
        assertTrue(again.alreadyRunning)
        val conflict = api.createSession("r_2") as CreateSessionResult.Conflict
        assertEquals("r_9", conflict.session!!.routeId)
        assertEquals("Une session est déjà en cours sur un autre parcours.", conflict.message)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/device/sessions", req.path)
        assertEquals("""{"routeId":"r_1"}""", req.body.readUtf8())
        assertTrue(req.getHeader("Content-Type")!!.startsWith("application/json"))
    }

    @Test
    fun `envoi d'un lot de points`() = runBlocking {
        server.enqueue(json(200, """{"ack":2000,"accepted":2,"rejected":0,"stats":{"speedKmh":20.5},"messages":[]}"""))
        val pts = listOf(TrackPoint(1000, 45.0, 5.0, acc = 4.0), TrackPoint(2000, 45.0001, 5.0001, spd = 6.9, bat = 80))
        val r = api.sendPoints("s_1", pts)
        assertEquals(2000L, r.ack)
        assertEquals(20.5, r.stats!!.speedKmh, 0.0)
        val req = server.takeRequest()
        assertEquals("/api/device/sessions/s_1/points", req.path)
        val sent = PixelJson.decodeFromString(PointsRequest.serializer(), req.body.readUtf8())
        assertEquals(pts, sent.points)
    }

    @Test
    fun `commandes, messages et accuse`() = runBlocking {
        server.enqueue(json(200, """{"ok":true,"status":"paused"}"""))
        server.enqueue(json(200, """{"ok":true,"status":"live"}"""))
        server.enqueue(json(200, """{"message":{"id":"m_9","author":"Moi","text":"Merci !","fromRider":true,"createdAt":5,"deliveredAt":null}}"""))
        server.enqueue(json(200, """{"ok":true,"deliveredAt":1781000000000}"""))
        server.enqueue(json(200, """{"ok":true,"status":"finished","summary":{"distM":1000,"messagesCount":2}}"""))

        assertEquals("paused", api.pause("s_1", 1234).status)
        assertEquals("live", api.resume("s_1", null).status)
        assertTrue(api.sendMessage("s_1", "Merci !").fromRider)
        assertEquals(1781000000000L, api.ackMessage("m_9").deliveredAt)
        assertEquals(2, api.stop("s_1").summary!!.messagesCount)

        server.takeRequest().let { assertEquals("/api/device/sessions/s_1/pause", it.path); assertEquals("""{"t":1234}""", it.body.readUtf8()) }
        server.takeRequest().let { assertEquals("/api/device/sessions/s_1/resume", it.path); assertEquals("{}", it.body.readUtf8()) }
        server.takeRequest().let { assertEquals("/api/device/sessions/s_1/messages", it.path); assertEquals("""{"text":"Merci !"}""", it.body.readUtf8()) }
        assertEquals("/api/device/messages/m_9/ack", server.takeRequest().path)
        assertEquals("/api/device/sessions/s_1/stop", server.takeRequest().path)
    }

    @Test
    fun `erreur HTTP avec message du serveur`() = runBlocking {
        server.enqueue(json(401, """{"error":"Jeton d'appareil invalide."}"""))
        try {
            api.ping()
            fail("401 attendu")
        } catch (e: ApiException.Http) {
            assertEquals(401, e.code)
            assertTrue(e.isAuthError)
            assertFalse(e.retryable)
            assertEquals("Jeton d'appareil invalide. (401)", e.userMessage)
        }
    }

    @Test
    fun `429 avec Retry-After et 503 sans corps JSON`() = runBlocking {
        server.enqueue(json(429, """{"error":"Trop de requêtes."}""").setHeader("Retry-After", "7"))
        server.enqueue(MockResponse().setResponseCode(503).setBody("<html>indisponible</html>"))
        val e1 = runCatching { api.routes() }.exceptionOrNull() as ApiException.Http
        assertEquals(7L, e1.retryAfterS)
        assertTrue(e1.retryable)
        val e2 = runCatching { api.routes() }.exceptionOrNull() as ApiException.Http
        assertEquals(503, e2.code)
        assertNull(e2.serverMessage)
        assertEquals("Fonction non configurée sur le serveur (503)", e2.userMessage)
    }

    @Test
    fun `reponse non JSON et coupure reseau`() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody("<!doctype html><title>Site</title>"))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        val bad = runCatching { api.ping() }.exceptionOrNull()
        assertTrue(bad is ApiException.BadResponse)
        val net = runCatching { api.ping() }.exceptionOrNull()
        assertTrue("$net", net is ApiException.Network)
        assertTrue((net as ApiException).retryable)
    }

    @Test
    fun `strava, sorties du serveur, GPX et simulation`() = runBlocking {
        server.enqueue(json(200, """{"configured":true,"clientId":"123","linked":true,"athleteName":"Cycliste","linkedAt":1781000000000,"canUpload":true,"prefs":{"rides":true,"sims":false},"callbackDomain":"quedeswatts.com"}"""))
        val st = api.stravaStatus()
        assertTrue(st.linked && st.canUpload)
        assertFalse(st.prefs.sims)
        assertEquals("/api/device/strava", server.takeRequest().path)

        server.enqueue(json(200, """{"configured":true,"linked":false,"prefs":{}}"""))
        api.saveStravaApp("123", "abc")
        server.takeRequest().let {
            assertEquals("PUT", it.method)
            assertEquals("/api/device/strava/app", it.path)
            assertEquals("""{"clientId":"123","clientSecret":"abc"}""", it.body.readUtf8())
        }

        server.enqueue(json(200, """{"configured":true,"prefs":{"rides":false,"sims":true}}"""))
        assertFalse(api.setStravaPrefs(rides = false).prefs.rides)
        server.takeRequest().let {
            assertEquals("/api/device/strava/prefs", it.path)
            assertEquals("""{"rides":false}""", it.body.readUtf8())
        }

        server.enqueue(json(200, """{"url":"https://www.strava.com/oauth/authorize?client_id=123"}"""))
        assertTrue(api.stravaLinkUrl().startsWith("https://www.strava.com/oauth/authorize"))
        assertEquals("POST", server.takeRequest().method)

        server.enqueue(json(200, """{"configured":true,"linked":false}"""))
        assertFalse(api.unlinkStrava().linked)
        assertEquals("DELETE", server.takeRequest().method)

        server.enqueue(json(200, """{"sessions":[{"id":"s_1","routeId":"r","routeName":"Col","status":"finished","startedAt":1,"endedAt":2,"simFactor":60,"distM":10100.5,"movingS":1700,"gainM":180,"arrived":true,
            "strava":{"status":"done","activityId":"5555","error":null,"url":"https://www.strava.com/activities/5555"}},
            {"id":"s_2","routeId":"r","routeName":"Col","status":"finished","startedAt":1,"simFactor":null,"strava":{"status":null}}]}"""))
        val list = api.serverSessions()
        assertTrue(list[0].isSimulation && list[0].strava.sent)
        assertFalse(list[1].isSimulation)
        assertNull(list[1].strava.status)

        server.takeRequest()
        server.enqueue(json(202, """{"strava":{"status":"queued"}}"""))
        assertTrue(api.sendToStrava("s_2").inProgress)
        assertEquals("/api/device/sessions/s_2/strava", server.takeRequest().path)

        server.enqueue(MockResponse().setResponseCode(200).setHeader("Content-Type", "application/gpx+xml").setBody("<gpx><trk><type>cycling</type></trk></gpx>"))
        assertTrue(api.sessionGpx("s_1").contains("<type>cycling</type>"))
        assertEquals("/api/device/sessions/s_1/export.gpx", server.takeRequest().path)

        server.enqueue(json(201, """{"session":{"id":"s_3","routeId":"r","routeName":"Col","status":"live","startedAt":5,"simFactor":60},"shareUrl":"https://x/"}"""))
        val sim = api.simulate("r", 60, 4.8, strava = true)
        assertEquals(60.0, sim.session!!.simFactor!!, 0.0)
        server.takeRequest().let {
            assertEquals("/api/device/routes/r/simulate", it.path)
            assertEquals("""{"factor":60,"flatKmh":4.8,"strava":true}""", it.body.readUtf8())
        }

        server.enqueue(json(200, """{"session":null}"""))
        assertNull(api.simulation().session)
        server.takeRequest()

        server.enqueue(json(409, """{"error":"Un vrai direct est en cours sur « Col » : impossible de lancer une simulation."}"""))
        try {
            api.simulate("r", 60, 25.0, strava = null)
            fail("409 attendu")
        } catch (e: ApiException.Http) {
            assertEquals(409, e.code)
            assertTrue(e.userMessage.contains("vrai direct"))
        }
        assertEquals("""{"factor":60,"flatKmh":25.0}""", server.takeRequest().body.readUtf8())

        server.enqueue(json(200, """{"ok":true,"session":null}"""))
        api.stopSimulation()
        assertEquals("/api/device/simulation/stop", server.takeRequest().path)
    }

    @Test
    fun `appairage par QR code`() = runBlocking {
        server.enqueue(json(200, """{"token":"jeton-du-serveur","server":"https://velo.test","athlete":{"id":"a_zoe12345","slug":"zoe","name":"Zoé","color":"#33ccff","main":false}}"""))
        val paired = api.claimPairing("AbCdEfGhIjKlMnOpQrStUvWx")
        assertEquals("jeton-du-serveur", paired.token)
        assertEquals("Zoé", paired.athlete?.name)
        val req = server.takeRequest()
        assertEquals("/api/pair", req.path)
        assertEquals("""{"code":"AbCdEfGhIjKlMnOpQrStUvWx"}""", req.body.readUtf8())

        server.enqueue(json(404, """{"error":"Code d'appairage expiré ou déjà utilisé."}"""))
        try {
            api.claimPairing("AbCdEfGhIjKlMnOpQrStUvWx")
            fail("404 attendu")
        } catch (e: ApiException.Http) {
            assertEquals(404, e.code)
            assertTrue(e.userMessage.contains("expiré"))
        }

        val link = PairingLink.parse("https://quedeswatts.com", "AbCdEfGhIjKlMnOpQrStUvWx")!!
        assertEquals("https://quedeswatts.com", link.server)
        assertEquals("quedeswatts.com", link.host)
        assertEquals(null, PairingLink.parse("http://evil.example", "AbCdEfGhIjKlMnOpQrStUvWx"))
        assertEquals(null, PairingLink.parse("https://quedeswatts.com", "court"))
        assertEquals(null, PairingLink.parse(null, "AbCdEfGhIjKlMnOpQrStUvWx"))
    }

    @Test
    fun `alertes des amis`() = runBlocking {
        server.enqueue(json(200, """{"subscribers":3,"prefs":{"start":true,"finish":false,"sims":false}}"""))
        val st = api.pushStatus()
        assertEquals(3, st.subscribers)
        assertEquals(false, st.prefs.finish)
        assertEquals("/api/device/push", server.takeRequest().path)

        server.enqueue(json(200, """{"subscribers":3,"prefs":{"start":true,"finish":true,"sims":true}}"""))
        assertEquals(true, api.setPushPrefs(sims = true).prefs.sims)
        val put = server.takeRequest()
        assertEquals("PUT", put.method)
        assertEquals("/api/device/push/prefs", put.path)
        assertEquals("""{"sims":true}""", put.body.readUtf8())

        server.enqueue(json(202, """{"subscribers":3}"""))
        assertEquals(3, api.sendPush("Je pars !"))
        assertEquals("""{"text":"Je pars !"}""", server.takeRequest().body.readUtf8())

        server.enqueue(json(429, """{"error":"Patientez 12 s avant la prochaine notification.","retryAfterS":12}"""))
        try {
            api.sendPush("Encore")
            fail("429 attendu")
        } catch (e: ApiException.Http) {
            assertEquals(429, e.code)
            assertTrue(e.userMessage.contains("Patientez"))
        }
    }

    @Test
    fun `mise a jour de l appli - derniere version puis telechargement de l APK`() = runBlocking {
        server.enqueue(json(200, """{"latest":null}"""))
        assertNull(api.latestApp())
        assertEquals("/api/device/app", server.takeRequest().path)

        server.enqueue(json(200, """{"latest":{"versionCode":12,"versionName":"1.0.12","size":5,"sha256":"ab","publishedAt":7}}"""))
        val latest = api.latestApp()!!
        assertEquals(12, latest.versionCode)
        assertEquals(5L, latest.size)
        server.takeRequest()

        val apk = byteArrayOf(0x50, 0x4b, 3, 4, 9)
        server.enqueue(MockResponse().setResponseCode(200).setBody(okio.Buffer().write(apk)))
        val dest = java.io.File.createTempFile("qdw", ".apk").apply { deleteOnExit() }
        var seen = 0L
        assertEquals(5L, api.downloadApk(12, dest) { seen = it })
        assertEquals(5L, seen)
        assertTrue(apk.contentEquals(dest.readBytes()))
        server.takeRequest().let {
            assertEquals("/api/device/app/12/apk", it.path)
            assertEquals("Bearer jeton-secret", it.getHeader("Authorization"))
        }

        server.enqueue(json(404, """{"error":"Cette version de l’appli n’est pas disponible."}"""))
        try {
            api.downloadApk(11, dest)
            fail("404 attendu")
        } catch (e: ApiException.Http) {
            assertEquals(404, e.code)
        }
    }

    @Test
    fun `sorties annoncees de la personne`() = runBlocking {
        val one = """{"id":"an_1","athleteId":"main","athleteName":"Quentin","routeId":"r1","routeName":"Col","sport":"velo","startsAt":1781000000000,"note":"café","notify":true,"futur":1}"""
        server.enqueue(json(200, """{"announcements":[$one]}"""))
        val list = api.announcements()
        assertEquals(1, list.size)
        assertEquals(1781000000000L, list[0].startsAt)
        assertEquals("Col", list[0].routeName)
        assertEquals("/api/device/announcements", server.takeRequest().path)

        server.enqueue(json(201, """{"announcement":$one,"announcements":[$one]}"""))
        assertEquals("an_1", api.announce("r1", 1781000000000L, "  ", notify = false).single().id)
        server.takeRequest().let {
            assertEquals("POST", it.method)
            assertEquals("/api/device/announcements", it.path)
            val body = it.body.readUtf8()
            assertTrue(body, body.contains("\"routeId\":\"r1\""))
            assertTrue(body, body.contains("\"startsAt\":1781000000000"))
            assertTrue(body, body.contains("\"notify\":false"))
            assertFalse("note vide non envoyée : $body", body.contains("\"note\":\""))
        }

        server.enqueue(json(200, """{"announcements":[]}"""))
        assertTrue(api.deleteAnnouncement("an_1").isEmpty())
        server.takeRequest().let {
            assertEquals("DELETE", it.method)
            assertEquals("/api/device/announcements/an_1", it.path)
        }

        server.enqueue(json(400, """{"error":"Choisissez une heure de départ à venir (dans 5 minutes au moins)."}"""))
        try {
            api.announce("r1", 1, "", notify = true)
            fail("400 attendu")
        } catch (e: ApiException.Http) {
            assertEquals(400, e.code)
            assertTrue(e.serverMessage.orEmpty().contains("5 minutes"))
        }
    }

    @Test
    fun `envoi d'une video avec son image d'attente puis suppression`() = runBlocking {
        val video = java.io.File.createTempFile("qdw", ".mp4").apply { deleteOnExit(); writeBytes(byteArrayOf(0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70)) }
        val poster = java.io.File.createTempFile("qdw", ".jpg").apply { deleteOnExit(); writeBytes(byteArrayOf(-1, -40, -1, -39)) }
        server.enqueue(
            json(
                201,
                """{"message":{"id":"m_1","author":"Quentin","text":"au sommet","fromRider":true,"createdAt":5,"media":{"kind":"video","w":1280,"h":720,"durS":12.5,"t":1781000000000,"lat":45.1,"lon":5.7,"poster":true,"bytes":8}}}""",
            ),
        )
        val m = api.uploadMedia("s_1", video, video = true, t = 1781000000000L, caption = "au sommet", poster = poster)
        assertEquals("m_1", m.id)
        assertTrue(m.media!!.isVideo)
        assertEquals(12.5, m.media!!.durS!!, 0.0)
        assertEquals(45.1, m.media!!.lat!!, 0.0)
        server.takeRequest().let {
            assertEquals("POST", it.method)
            assertEquals("/api/device/sessions/s_1/media", it.path)
            assertTrue(it.getHeader("Content-Type")!!.startsWith("multipart/form-data"))
            val body = it.body.readUtf8()
            assertTrue(body.contains("name=\"file\"; filename=\"video.mp4\""))
            assertTrue(body.contains("Content-Type: video/mp4"))
            assertTrue(body.contains("name=\"poster\"; filename=\"poster.jpg\""))
            assertTrue(body.contains("1781000000000"))
            assertTrue(body.contains("au sommet"))
        }

        // Photo sans image d'attente ; le message ancien format (sans media) reste lisible.
        server.enqueue(json(201, """{"message":{"id":"m_2","text":"","fromRider":true}}"""))
        assertNull(api.uploadMedia("s_1", poster, video = false, t = 7).media)
        server.takeRequest().body.readUtf8().let {
            assertTrue(it.contains("filename=\"photo.jpg\""))
            assertFalse(it.contains("name=\"poster\""))
        }

        server.enqueue(json(413, """{"error":"Vidéo trop lourde (50 Mo au plus)."}"""))
        try {
            api.uploadMedia("s_1", video, video = true, t = 7)
            fail("413 attendu")
        } catch (e: ApiException.Http) {
            assertEquals(413, e.code)
        }
        server.takeRequest()

        server.enqueue(json(200, """{"ok":true}"""))
        api.deleteMedia("m_1")
        server.takeRequest().let {
            assertEquals("DELETE", it.method)
            assertEquals("/api/device/media/m_1", it.path)
        }
    }
}
