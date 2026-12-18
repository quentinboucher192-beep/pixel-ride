package fr.pixelride.core.upload

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeoutOrNull

/** État de l'envoi, affiché dans l'application. */
data class UploadStatus(
    /** Heure du dernier envoi réussi (ms), null si aucun. */
    val lastSuccessAt: Long? = null,
    /** Message de la dernière erreur (null si le dernier envoi a réussi). */
    val lastError: String? = null,
    val consecutiveFailures: Int = 0,
    /** Heure prévue du prochain essai après un échec (ms). */
    val nextRetryAt: Long? = null,
    val authProblem: Boolean = false,
)

/**
 * Boucle d'envoi d'une session : vide la file toutes les [intervalMs] ms (5 s par défaut,
 * réglable de 2 à 30 s), réessaie avec une attente croissante après un échec, et peut être
 * réveillée à tout moment par [wakeUp] (retour du réseau, pause, arrêt…).
 *
 * Se termine quand l'arrêt a été transmis ou quand le serveur indique que la session est close.
 */
class UploadLoop(
    private val uploader: Uploader,
    private val sessionId: String,
    private val intervalMs: () -> Long,
    private val listener: Uploader.Listener? = null,
    private val backoff: Backoff = Backoff(initialMs = 2_000, maxMs = 60_000),
    private val authRetryMs: Long = 120_000,
    private val clock: () -> Long = System::currentTimeMillis,
    private val onStatus: suspend (UploadStatus) -> Unit = {},
) {
    private val wake = Channel<Unit>(Channel.CONFLATED)

    @Volatile
    var status: UploadStatus = UploadStatus()
        private set

    /** Interrompt l'attente en cours : un envoi est tenté immédiatement. */
    fun wakeUp() {
        wake.trySend(Unit)
    }

    suspend fun run(): Uploader.Result {
        var failures = 0
        while (true) {
            when (val result = uploader.drain(sessionId, listener)) {
                is Uploader.Result.Drained -> {
                    failures = 0
                    publish(UploadStatus(lastSuccessAt = clock()))
                    if (result.finished) return result
                    sleep(intervalMs().coerceIn(MIN_INTERVAL_MS, MAX_INTERVAL_MS))
                }
                is Uploader.Result.Failed -> {
                    if (result.kind == Uploader.FailureKind.SESSION_CLOSED) {
                        publish(status.copy(lastError = result.error.userMessage, nextRetryAt = null))
                        return result
                    }
                    failures++
                    val delay = when (result.kind) {
                        Uploader.FailureKind.AUTH -> authRetryMs
                        else -> maxOf(backoff.delayMs(failures), result.retryAfterMs ?: 0L)
                    }
                    publish(
                        status.copy(
                            lastError = result.error.userMessage,
                            consecutiveFailures = failures,
                            nextRetryAt = clock() + delay,
                            authProblem = result.kind == Uploader.FailureKind.AUTH,
                        ),
                    )
                    sleep(delay)
                }
            }
        }
    }

    private suspend fun publish(s: UploadStatus) {
        status = s
        onStatus(s)
    }

    private suspend fun sleep(ms: Long) {
        withTimeoutOrNull(ms) { wake.receive() }
    }

    companion object {
        const val MIN_INTERVAL_MS = 2_000L
        const val MAX_INTERVAL_MS = 30_000L
        const val DEFAULT_INTERVAL_MS = 5_000L
    }
}
