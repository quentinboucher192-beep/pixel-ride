package fr.pixelride.core.api

import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLException

/** Erreur d'appel à l'API, avec un message en français pour l'utilisateur. */
sealed class ApiException(message: String, cause: Throwable? = null) : Exception(message, cause) {
    /** Message lisible, en français. */
    abstract val userMessage: String

    /** Vrai si un nouvel essai plus tard a des chances de réussir (réseau, 5xx, 429…). */
    abstract val retryable: Boolean

    /** Le serveur a répondu avec un code d'erreur. */
    class Http(
        val code: Int,
        /** Message `error` renvoyé par le serveur, s'il existe. */
        val serverMessage: String?,
        val body: String?,
        /** En-tête Retry-After (secondes), s'il est présent. */
        val retryAfterS: Long? = null,
    ) : ApiException("HTTP $code${serverMessage?.let { " : $it" } ?: ""}") {
        override val userMessage: String
            get() {
                val base = serverMessage?.takeIf { it.isNotBlank() } ?: when (code) {
                    400 -> "Données refusées par le serveur"
                    401 -> "Jeton d'appareil refusé"
                    403 -> "Accès refusé"
                    404 -> "Introuvable sur le serveur"
                    409 -> "Conflit avec l'état du serveur"
                    413 -> "Envoi trop volumineux"
                    429 -> "Trop de requêtes, nouvel essai bientôt"
                    503 -> "Fonction non configurée sur le serveur"
                    in 500..599 -> "Erreur du serveur"
                    else -> "Réponse inattendue du serveur"
                }
                return "$base ($code)"
            }

        override val retryable: Boolean
            get() = code == 408 || code == 425 || code == 429 || code >= 500

        val isAuthError: Boolean get() = code == 401 || code == 403
    }

    /** Pas de réponse : réseau coupé, serveur injoignable, délai dépassé… */
    class Network(cause: IOException) : ApiException(cause.message ?: cause.javaClass.simpleName, cause) {
        override val userMessage: String
            get() = when (cause) {
                is UnknownHostException -> "Serveur introuvable : vérifiez l'adresse et la connexion"
                is SocketTimeoutException -> "Le serveur ne répond pas (délai dépassé)"
                is ConnectException -> "Connexion au serveur impossible"
                is SSLException -> "Connexion sécurisée impossible (certificat ?)"
                else -> "Réseau indisponible"
            }
        override val retryable: Boolean get() = true
    }

    /** Réponse reçue mais illisible (ce n'est probablement pas un serveur Que des watts). */
    class BadResponse(detail: String, cause: Throwable? = null) : ApiException(detail, cause) {
        override val userMessage: String
            get() = "Réponse illisible : est-ce bien l'adresse d'un serveur Que des watts ?"
        override val retryable: Boolean get() = true
    }
}
