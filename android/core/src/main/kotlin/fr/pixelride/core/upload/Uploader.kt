package fr.pixelride.core.upload

import fr.pixelride.core.api.ApiException
import fr.pixelride.core.api.RideApi
import fr.pixelride.core.model.ApiLimits
import fr.pixelride.core.model.PointsResponse
import fr.pixelride.core.model.StopResponse
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.math.max

/**
 * Vide le tampon vers le serveur, dans l'ordre chronologique :
 * points (par lots de 1 000 au plus), puis commandes pause / reprise / arrêt à leur place.
 *
 * - Un lot accepté (2xx) est retiré du tampon jusqu'à `max(ack, heure du dernier point du lot)` :
 *   le serveur a traité tout le lot (points acceptés, déjà reçus ou rejetés). Renvoyer un point
 *   rejeté (ex. vitesse aberrante) ne servirait à rien et bloquerait la file.
 * - 413 : la taille du lot est divisée par deux. 400 : idem, jusqu'à isoler le point fautif, qui est
 *   alors abandonné (signalé par [Listener.onPointsDropped]).
 * - Réseau, 5xx, 429 : échec temporaire, la file reprend plus tard au même endroit (envoi idempotent).
 */
class Uploader(
    private val api: RideApi,
    private val store: OutboxStore,
    private val maxBatch: Int = ApiLimits.MAX_POINTS_PER_BATCH,
) {
    init {
        require(maxBatch in 1..ApiLimits.MAX_POINTS_PER_BATCH)
    }

    interface Listener {
        /** Réponse à un lot de points (statistiques et messages non acquittés). */
        suspend fun onPointsResponse(sessionId: String, response: PointsResponse, sentCount: Int) {}

        /** Une commande a été traitée (ou ignorée car devenue sans objet). */
        suspend fun onControlDone(sessionId: String, control: PendingControl, outcome: ControlOutcome) {}

        /** Des points refusés définitivement par le serveur ont été retirés du tampon. */
        suspend fun onPointsDropped(sessionId: String, count: Int, error: ApiException) {}
    }

    sealed interface ControlOutcome {
        data class Done(val status: String?) : ControlOutcome
        data class Stopped(val response: StopResponse?) : ControlOutcome

        /** Refusée par le serveur (déjà en pause, déjà terminée…) : retirée de la file. */
        data class Skipped(val error: ApiException.Http) : ControlOutcome
    }

    enum class FailureKind {
        /** Réseau, serveur indisponible, limite de débit : réessayer plus tard. */
        TRANSIENT,

        /** Jeton refusé (401/403) : réessayer lentement, l'utilisateur doit corriger le jeton. */
        AUTH,

        /** La session n'existe plus ou n'est plus en cours côté serveur. */
        SESSION_CLOSED,
    }

    sealed interface Result {
        val sentPoints: Int

        /** Tout le tampon a été envoyé ; [finished] si la commande d'arrêt a été transmise. */
        data class Drained(override val sentPoints: Int, val finished: Boolean, val stopResponse: StopResponse? = null) : Result

        data class Failed(val error: ApiException, val kind: FailureKind, override val sentPoints: Int) : Result {
            /** Délai demandé par le serveur (Retry-After), en ms. */
            val retryAfterMs: Long? get() = (error as? ApiException.Http)?.retryAfterS?.let { it * 1000 }
        }
    }

    private val mutex = Mutex()

    /** Plafond appris après un 413 (le serveur refuse les lots plus gros). */
    private var ceiling = maxBatch
    private var batchSize = maxBatch

    /** Taille du prochain lot (réduite temporairement après un 413 / 400). */
    val currentBatchSize: Int get() = batchSize

    suspend fun drain(sessionId: String, listener: Listener? = null): Result =
        mutex.withLock { drainLocked(sessionId, listener) }

    private suspend fun drainLocked(sessionId: String, listener: Listener?): Result {
        var sent = 0
        while (true) {
            val control = store.firstControl(sessionId)
            val batch = store.pendingPoints(sessionId, control?.t, batchSize)
            if (batch.isNotEmpty()) {
                val response = try {
                    api.sendPoints(sessionId, batch)
                } catch (e: ApiException) {
                    when (val decision = onPointsError(sessionId, batch.size, batch.first().t, e, listener)) {
                        PointsDecision.Retry -> continue
                        is PointsDecision.Fail -> {
                            if (decision.kind == FailureKind.SESSION_CLOSED && hasPendingStop(sessionId)) {
                                // L'arrêt était demandé et la session est déjà close : rien à ajouter.
                                store.clear(sessionId)
                                return Result.Drained(sent, finished = true)
                            }
                            return Result.Failed(e, decision.kind, sent)
                        }
                    }
                }
                val lastT = batch.last().t
                store.deletePointsUpTo(sessionId, max(lastT, response.ack ?: Long.MIN_VALUE))
                sent += batch.size
                if (batchSize < ceiling && batch.size == batchSize) batchSize = minOf(ceiling, batchSize * 2)
                listener?.onPointsResponse(sessionId, response, batch.size)
                continue
            }
            if (control == null) return Result.Drained(sent, finished = false)

            val outcome: ControlOutcome = try {
                when (control.type) {
                    ControlType.PAUSE -> ControlOutcome.Done(api.pause(sessionId, control.t).status)
                    ControlType.RESUME -> ControlOutcome.Done(api.resume(sessionId, control.t).status)
                    ControlType.STOP -> ControlOutcome.Stopped(api.stop(sessionId))
                }
            } catch (e: ApiException) {
                val http = e as? ApiException.Http
                when {
                    http == null || http.retryable -> return Result.Failed(e, FailureKind.TRANSIENT, sent)
                    http.isAuthError -> return Result.Failed(e, FailureKind.AUTH, sent)
                    control.type == ControlType.STOP && (http.code == 404 || http.code == 409 || http.code == 410) ->
                        ControlOutcome.Stopped(null)
                    control.type != ControlType.STOP && (http.code == 404 || http.code == 410) ->
                        return Result.Failed(e, FailureKind.SESSION_CLOSED, sent)
                    else -> ControlOutcome.Skipped(http)
                }
            }
            store.deleteControl(control.id)
            listener?.onControlDone(sessionId, control, outcome)
            if (control.type == ControlType.STOP) {
                store.clear(sessionId)
                return Result.Drained(sent, finished = true, stopResponse = (outcome as? ControlOutcome.Stopped)?.response)
            }
        }
    }

    private sealed interface PointsDecision {
        data object Retry : PointsDecision
        data class Fail(val kind: FailureKind) : PointsDecision
    }

    private suspend fun hasPendingStop(sessionId: String): Boolean =
        store.controls(sessionId).any { it.type == ControlType.STOP }

    private suspend fun onPointsError(
        sessionId: String,
        size: Int,
        firstT: Long,
        e: ApiException,
        listener: Listener?,
    ): PointsDecision {
        val http = e as? ApiException.Http ?: return PointsDecision.Fail(FailureKind.TRANSIENT)
        return when {
            http.retryable -> PointsDecision.Fail(FailureKind.TRANSIENT)
            http.isAuthError -> PointsDecision.Fail(FailureKind.AUTH)
            http.code == 404 || http.code == 409 || http.code == 410 -> PointsDecision.Fail(FailureKind.SESSION_CLOSED)
            http.code == 413 && size > 1 -> {
                ceiling = max(1, size / 2)
                batchSize = ceiling
                PointsDecision.Retry
            }
            size > 1 -> {
                // 400 / 422 / 413 sur un lot : on resserre pour isoler le point refusé.
                batchSize = max(1, size / 2)
                PointsDecision.Retry
            }
            else -> {
                // Un seul point, refusé définitivement : on l'abandonne pour ne pas bloquer la file.
                store.deletePointsUpTo(sessionId, firstT)
                listener?.onPointsDropped(sessionId, 1, http)
                batchSize = ceiling
                PointsDecision.Retry
            }
        }
    }
}
