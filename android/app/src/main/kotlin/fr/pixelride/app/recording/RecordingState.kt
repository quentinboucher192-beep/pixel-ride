package fr.pixelride.app.recording

import fr.pixelride.core.model.LiveStats
import fr.pixelride.core.model.SessionSummary
import fr.pixelride.core.recording.ActiveRecording
import fr.pixelride.core.upload.UploadStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

enum class RecordingPhase {
    IDLE,
    STARTING,
    RECORDING,
    PAUSED,

    /** STOP demandé : envoi des derniers points puis de l'arrêt. */
    STOPPING,

    /** Arrêt confirmé par le serveur (écran STAGE CLEAR). */
    FINISHED,

    /** La session a été close côté serveur (arrêt par l'admin, suppression…). */
    CLOSED_BY_SERVER,
}

/** État de l'enregistrement, partagé entre le service et l'interface (même processus). */
data class RecordingUiState(
    val active: ActiveRecording? = null,
    val phase: RecordingPhase = RecordingPhase.IDLE,
    /** Statistiques du serveur (il fait foi) et heure de leur réception. */
    val stats: LiveStats? = null,
    val statsReceivedAt: Long? = null,
    /** Vitesse GPS instantanée (km/h), affichée entre deux réponses du serveur. */
    val gpsSpeedKmh: Double? = null,
    val lastFixAt: Long? = null,
    val lat: Double? = null,
    val lon: Double? = null,
    val accuracyM: Double? = null,
    val gpsAvailable: Boolean = true,
    val battery: Int? = null,
    val pendingPoints: Int = 0,
    val rejectedFixes: Long = 0,
    val droppedPoints: Int = 0,
    val upload: UploadStatus = UploadStatus(),
    val socketConnected: Boolean = false,
    val summary: SessionSummary? = null,
    /** Message d'information ou d'erreur à afficher. */
    val notice: String? = null,
)

class RecordingStateHolder {
    private val mutable = MutableStateFlow(RecordingUiState())
    val state: StateFlow<RecordingUiState> = mutable.asStateFlow()

    fun update(transform: (RecordingUiState) -> RecordingUiState) = mutable.update(transform)

    fun reset(active: ActiveRecording?, phase: RecordingPhase) {
        mutable.value = RecordingUiState(active = active, phase = phase)
    }
}
