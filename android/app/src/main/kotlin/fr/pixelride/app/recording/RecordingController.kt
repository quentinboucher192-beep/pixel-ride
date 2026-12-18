package fr.pixelride.app.recording

import android.content.Context
import fr.pixelride.app.AppContainer
import fr.pixelride.core.model.SessionInfo

/** Commandes de l'interface vers le service d'enregistrement. */
object RecordingController {
    /** Commence (ou reprend) l'enregistrement d'une session créée sur le serveur. */
    suspend fun begin(context: Context, container: AppContainer, session: SessionInfo, shareUrl: String) {
        SessionUploadWorker.cancel(context, session.id)
        val rec = container.beginRide(session, shareUrl)
        container.recordingState.reset(rec, RecordingPhase.STARTING)
        RecordingService.start(context)
    }

    /** Relance le service si un enregistrement est en cours (après un redémarrage de l'appli). */
    fun ensureRunning(context: Context) = RecordingService.start(context)

    fun pause(context: Context) = RecordingService.command(context, RecordingService.ACTION_PAUSE)

    fun resume(context: Context) = RecordingService.command(context, RecordingService.ACTION_RESUME)

    fun stop(context: Context) = RecordingService.command(context, RecordingService.ACTION_STOP)

    fun reconfigure(context: Context) = RecordingService.command(context, RecordingService.ACTION_RECONFIGURE)
}
