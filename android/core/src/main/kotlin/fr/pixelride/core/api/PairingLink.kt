package fr.pixelride.core.api

/**
 * Lien d'appairage `quedeswatts://setup?server=…&code=…` (QR code de l'admin, Réglages → TÉLÉPHONE).
 * Le code, à usage unique, s'échange contre le jeton d'appareil (POST /api/pair).
 */
data class PairingLink(val server: String, val code: String) {
    /** Nom affiché pour la confirmation (« quedeswatts.com »). */
    val host: String get() = server.substringAfter("://").substringBefore('/').substringBefore(':')

    companion object {
        private val CODE = Regex("^[A-Za-z0-9_-]{20,64}$")

        /** Null si l'adresse n'est pas un serveur HTTPS valable ou si le code est mal formé. */
        fun parse(server: String?, code: String?): PairingLink? {
            val url = server?.let { ServerUrl.normalize(it) } ?: return null
            val c = code?.trim() ?: return null
            return if (CODE.matches(c)) PairingLink(url, c) else null
        }
    }
}
