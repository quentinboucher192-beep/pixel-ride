package fr.pixelride.core.api

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Normalisation de l'adresse du serveur saisie par l'utilisateur. */
object ServerUrl {
    private val LOCAL_HOSTS = setOf("localhost", "127.0.0.1", "10.0.2.2")

    /**
     * « velo.exemple.fr », « https://velo.exemple.fr/ » ou « https://velo.exemple.fr/live/abc »
     * deviennent « https://velo.exemple.fr ». Le HTTP en clair n'est accepté que pour les
     * adresses locales de développement (émulateur : 10.0.2.2). Renvoie null si l'adresse est invalide.
     */
    fun normalize(input: String): String? {
        val trimmed = input.trim().trimEnd('/')
        if (trimmed.isEmpty() || trimmed.any { it.isWhitespace() }) return null
        val withScheme = if (trimmed.contains("://")) trimmed else "https://$trimmed"
        val url = withScheme.toHttpUrlOrNull() ?: return null
        if (url.host.isBlank() || (!url.host.contains('.') && url.host !in LOCAL_HOSTS)) return null
        if (!url.isHttps && url.host !in LOCAL_HOSTS) return null
        val root = HttpUrl.Builder().scheme(url.scheme).host(url.host).port(url.port).build()
        return root.toString().trimEnd('/')
    }
}
