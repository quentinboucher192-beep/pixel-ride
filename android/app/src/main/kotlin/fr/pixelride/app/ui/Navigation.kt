package fr.pixelride.app.ui

import android.app.Application
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.recording.RecordingController
import fr.pixelride.core.api.PairingLink
import kotlinx.coroutines.launch

sealed interface Screen {
    /** Premier lancement ou modification du serveur / jeton. */
    data object Setup : Screen
    data object Routes : Screen
    data class RouteDetail(val routeId: String) : Screen
    data object Recording : Screen
    data object History : Screen
    data object Settings : Screen
    data object Licenses : Screen
}

/** Pile de navigation simple (conservée lors d'une rotation). */
class NavViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container
    val stack = mutableStateListOf<Screen>()
    val ready = mutableStateOf(false)
    /** Retour de Strava reçu avant la fin du démarrage : ouvrir les réglages ensuite. */
    private var pendingSettings = false
    /** Lien d'appairage reçu (QR code de l'admin), en attente de confirmation sur l'écran SERVEUR. */
    val pairing = mutableStateOf<PairingLink?>(null)
    /** Lien d'appairage illisible (adresse non HTTPS, code abîmé). */
    val pairingInvalid = mutableStateOf(false)
    private var pendingPairing = false

    init {
        viewModelScope.launch {
            val s = container.settings.current()
            if (!s.isConfigured) {
                stack.add(Screen.Setup)
            } else {
                stack.add(Screen.Routes)
                if (s.activeRecording != null) {
                    // Reprise après un redémarrage de l'appli : on relance le service.
                    runCatching { RecordingController.ensureRunning(getApplication()) }
                    stack.add(Screen.Recording)
                }
            }
            ready.value = true
            if (pendingSettings) {
                pendingSettings = false
                openSettings()
            }
            if (pendingPairing) {
                pendingPairing = false
                showSetup()
            }
        }
    }

    val current: Screen? get() = stack.lastOrNull()

    fun push(screen: Screen) {
        if (current != screen) stack.add(screen)
    }

    /** Remplace toute la pile (ex. après la configuration initiale). */
    fun resetTo(vararg screens: Screen) {
        stack.clear()
        stack.addAll(screens)
    }

    fun back(): Boolean {
        if (stack.size <= 1) return false
        stack.removeAt(stack.size - 1)
        return true
    }

    /** Ouvre les réglages (lien de retour de Strava), sans les empiler deux fois. */
    fun openSettings() {
        if (!ready.value) {
            pendingSettings = true
            return
        }
        if (current == Screen.Settings || current == Screen.Setup) return
        stack.removeAll { it == Screen.Settings }
        stack.add(Screen.Settings)
    }

    /** Lien quedeswatts://setup : ouvre l'écran SERVEUR, qui demande confirmation avant tout échange. */
    fun openPairing(link: PairingLink?) {
        pairing.value = link
        pairingInvalid.value = link == null
        if (!ready.value) {
            pendingPairing = true
            return
        }
        showSetup()
    }

    private fun showSetup() {
        if (current == Screen.Setup) return
        // Pas pendant un enregistrement : l'écran SERVEUR s'ouvre par-dessus, la sortie continue.
        stack.removeAll { it == Screen.Setup }
        stack.add(Screen.Setup)
    }

    fun openRecording() {
        if (!ready.value) return
        stack.removeAll { it == Screen.Recording }
        if (stack.isEmpty()) stack.add(Screen.Routes)
        stack.add(Screen.Recording)
    }
}
