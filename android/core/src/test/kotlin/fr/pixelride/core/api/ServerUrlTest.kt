package fr.pixelride.core.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerUrlTest {
    @Test
    fun normalisation() {
        assertEquals("https://velo.exemple.fr", ServerUrl.normalize("velo.exemple.fr"))
        assertEquals("https://velo.exemple.fr", ServerUrl.normalize("  https://velo.exemple.fr/  "))
        assertEquals("https://velo.exemple.fr", ServerUrl.normalize("https://velo.exemple.fr/live/abc?k=1"))
        assertEquals("https://velo.exemple.fr:8443", ServerUrl.normalize("https://velo.exemple.fr:8443/"))
        assertEquals("http://10.0.2.2:8787", ServerUrl.normalize("http://10.0.2.2:8787"))
        assertEquals("http://localhost:8787", ServerUrl.normalize("http://localhost:8787/"))
    }

    @Test
    fun refus() {
        assertNull(ServerUrl.normalize(""))
        assertNull(ServerUrl.normalize("pas une adresse"))
        assertNull(ServerUrl.normalize("http://velo.exemple.fr")) // HTTP en clair refusé hors développement
        assertNull(ServerUrl.normalize("ftp://velo.exemple.fr"))
        assertNull(ServerUrl.normalize("intranet"))
    }
}
