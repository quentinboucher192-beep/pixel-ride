package fr.pixelride.core.model

import fr.pixelride.core.json.PixelJson
import fr.pixelride.core.recording.ActiveRecording
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelsTest {
    @Test
    fun `liste des parcours conforme a docs API`() {
        val json = """
            { "routes": [ { "id": "r_8f3a", "slug": "col-de-la-croix", "name": "Col de la Croix",
              "description": "", "color": "#ffcc00", "distanceM": 84210, "gainM": 1420, "lossM": 1415,
              "stars": 4, "bbox": [45.1, 5.6, 45.4, 5.9], "updatedAt": 1781000000000, "nouveauChamp": 3 } ] }
        """
        val r = PixelJson.decodeFromString(RoutesResponse.serializer(), json).routes.single()
        assertEquals("r_8f3a", r.id)
        assertEquals(84210.0, r.distanceM, 0.0)
        assertEquals(4, r.stars)
        assertEquals(listOf(45.1, 5.6, 45.4, 5.9), r.bbox)
        assertEquals(1781000000000L, r.updatedAt)
    }

    @Test
    fun `reponse a un lot avec stats et messages`() {
        val json = """
            { "ack": 1781000004000, "accepted": 5, "rejected": 1,
              "stats": { "t": 1781000004000, "startedAt": 1780999000000, "lat": 45.1, "lon": 5.7, "hidden": false,
                "speedKmh": 24.5, "maxSpeedKmh": 51.2, "avgMovingKmh": 22.1, "avgTotalKmh": 20.3,
                "elapsedS": 1004.2, "movingS": 950, "pauseS": 54, "pauseCount": 1, "paused": false,
                "manualPause": false, "pauseCurrentS": 0, "distDoneM": 6100.5, "distOnRouteM": 6050,
                "distRemainingM": 78160, "progress": 0.072, "gainDoneM": 120, "gainRemainingM": 1300,
                "lossRemainingM": 1290, "gradePct": 6.8, "eleM": null, "headingDeg": 182.5,
                "offRoute": false, "offRouteM": 3.2,
                "nextCheckpoint": { "id": "c1", "name": "Ravito", "kind": "ravito", "distM": 2400, "gainM": 180, "eta": 1781000600000.6 },
                "segment": { "id": "s1", "name": "Col", "kind": "boss", "progress": 0.4, "remainingM": 3100,
                  "avgGrade": 7.2, "maxGrade": 11.5, "elapsedS": 600 },
                "eta": 1781012000000.25, "battery": 76, "arrived": false },
              "messages": [ { "id": "m_1", "author": "Julie", "text": "ALLEZ !", "fromRider": false,
                "createdAt": 1781000000000, "deliveredAt": null } ] }
        """
        val r = PixelJson.decodeFromString(PointsResponse.serializer(), json)
        assertEquals(1781000004000L, r.ack)
        assertEquals(5, r.accepted)
        val s = r.stats!!
        assertEquals(24.5, s.speedKmh, 0.0)
        assertNull(s.eleM)
        assertEquals(1781012000000L, s.eta)
        assertEquals(1781000600001L, s.nextCheckpoint!!.eta)
        assertEquals("boss", s.segment!!.kind)
        assertEquals(76.0, s.battery!!, 0.0)
        assertEquals("Julie", r.messages.single().author)
        assertNull(r.messages.single().deliveredAt)
    }

    @Test
    fun `reponse minimale d'un lot (champs absents)`() {
        val r = PixelJson.decodeFromString(PointsResponse.serializer(), """{"ack":null,"accepted":0,"rejected":0}""")
        assertNull(r.ack)
        assertNull(r.stats)
        assertTrue(r.messages.isEmpty())
    }

    @Test
    fun `un point sans valeurs facultatives n'envoie pas de null`() {
        val p = TrackPoint(t = 1781000000000, lat = 45.12345, lon = 5.67891)
        val json = PixelJson.encodeToString(PointsRequest.serializer(), PointsRequest(listOf(p)))
        assertEquals("""{"points":[{"t":1781000000000,"lat":45.12345,"lon":5.67891}]}""", json)
        val full = TrackPoint(1781000000000, 45.12345, 5.67891, 412.3, 6.9, 4.0, 182.0, 76)
        val json2 = PixelJson.encodeToString(TrackPoint.serializer(), full)
        assertEquals("""{"t":1781000000000,"lat":45.12345,"lon":5.67891,"ele":412.3,"spd":6.9,"acc":4.0,"brg":182.0,"bat":76}""", json2)
    }

    @Test
    fun `session et conflit 409`() {
        val err = PixelJson.decodeFromString(
            ErrorResponse.serializer(),
            """{"error":"Une session est déjà en cours","session":{"id":"s_1","routeId":"r_2","routeSlug":"x","routeName":"Autre","status":"live","startedAt":1781000000000,"endedAt":null}}""",
        )
        assertEquals("Une session est déjà en cours", err.error)
        assertEquals("Autre", err.session!!.routeName)
        assertTrue(err.session!!.isOpen)
        assertFalse(err.session!!.copy(status = "finished").isOpen)
    }

    @Test
    fun `resume de fin de session`() {
        val json = """{"ok":true,"status":"finished","summary":{"distM":84210,"elapsedS":14000,"movingS":12000,
            "pauseS":2000,"pauseCount":4,"avgMovingKmh":25.2,"avgTotalKmh":21.6,"maxSpeedKmh":67.1,"gainDoneM":1420,
            "arrived":true,"passes":[{"checkpointId":"c1","name":"Ravito","t":1781000000000,"elapsedS":3600}],
            "segments":[{"segmentId":"s1","name":"Col","kind":"boss","startedAt":1,"endedAt":2,"durationS":1800,"avgSpeedKmh":12}],
            "messagesCount":12}}"""
        val r = PixelJson.decodeFromString(StopResponse.serializer(), json)
        assertEquals(12, r.summary!!.messagesCount)
        assertEquals("Ravito", r.summary!!.passes.single().name)
        assertEquals(1800.0, r.summary!!.segments.single().durationS, 0.0)
    }

    @Test
    fun `etat d'enregistrement persistant`() {
        val a = ActiveRecording("s_1", "r_1", "Col", "https://v.example/live/x", 1781000000000, manualPause = true)
        assertEquals(a, ActiveRecording.fromJson(a.toJson()))
        assertNull(ActiveRecording.fromJson("pas du json"))
        assertNull(ActiveRecording.fromJson(null))
    }
}
