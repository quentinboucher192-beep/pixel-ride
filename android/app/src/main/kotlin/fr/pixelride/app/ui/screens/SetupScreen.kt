package fr.pixelride.app.ui.screens

import android.app.Application
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.recording.RecordingController
import fr.pixelride.app.ui.components.Banner
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelLink
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTextField
import fr.pixelride.app.ui.components.PixelTopBar
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.api.PairingLink
import fr.pixelride.core.api.ServerUrl
import fr.pixelride.core.format.Fmt
import kotlinx.coroutines.launch

class SetupViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    var url by mutableStateOf("")
    var token by mutableStateOf("")
    var testing by mutableStateOf(false)
        private set
    var result by mutableStateOf<Pair<Boolean, String>?>(null)
        private set
    var saving by mutableStateOf(false)
        private set
    var pairing by mutableStateOf(false)
        private set
    private var loaded = false

    init {
        viewModelScope.launch {
            val s = container.settings.current()
            if (!loaded) {
                url = s.serverUrl
                token = container.settings.token().orEmpty()
                loaded = true
            }
        }
    }

    private fun validated(): Pair<String, String>? {
        val normalized = ServerUrl.normalize(url)
        if (normalized == null) {
            result = false to "Adresse invalide. Exemple : velo.mondomaine.fr (HTTPS obligatoire)."
            return null
        }
        if (token.isBlank()) {
            result = false to "Saisissez le jeton d'appareil (DEVICE_TOKEN du serveur)."
            return null
        }
        return normalized to token.trim()
    }

    /** « TESTER LA CONNEXION » : GET /api/device/ping avec le jeton saisi. */
    fun test() {
        val (u, t) = validated() ?: return
        testing = true
        result = null
        viewModelScope.launch {
            result = try {
                val ping = container.apiFor(u, t).ping()
                if (ping.ok) {
                    val who = ping.athlete?.name?.takeIf { it.isNotBlank() }?.let { " — téléphone de $it" } ?: ""
                    true to "Connecté à ${ping.name.ifBlank { "Que des watts" }}$who — heure du serveur : ${Fmt.clock(ping.time)}"
                } else {
                    false to "Le serveur a répondu, mais sans confirmer la connexion."
                }
            } catch (e: ApiException) {
                false to e.userMessage
            }
            testing = false
        }
    }

    /** Appairage par QR code (confirmé par « RELIER ») : le code contre le jeton, puis enregistrement. */
    fun pair(link: PairingLink, onDone: () -> Unit, onSaved: () -> Unit) {
        pairing = true
        result = null
        viewModelScope.launch {
            try {
                val t = container.apiFor(link.server, "").claimPairing(link.code).token
                loaded = true
                url = link.server
                token = t
                pairing = false
                onDone()
                save(onSaved)
            } catch (e: ApiException) {
                result = false to e.userMessage
                pairing = false
                onDone()
            }
        }
    }

    fun save(onSaved: () -> Unit) {
        val (u, t) = validated() ?: return
        saving = true
        viewModelScope.launch {
            container.settings.saveServer(u, t)
            url = u
            saving = false
            // Un enregistrement en cours repart avec la nouvelle configuration.
            if (container.settings.current().activeRecording != null) {
                runCatching { RecordingController.reconfigure(getApplication()) }
            }
            onSaved()
        }
    }
}

@Composable
fun SetupScreen(
    canGoBack: Boolean,
    onBack: () -> Unit,
    onSaved: () -> Unit,
    pairing: PairingLink? = null,
    pairingInvalid: Boolean = false,
    onPairingDone: () -> Unit = {},
) {
    val vm: SetupViewModel = viewModel()
    var showToken by remember { mutableStateOf(false) }
    // Un lien d'appairage non confirmé ne survit pas à l'écran.
    DisposableEffect(Unit) { onDispose { onPairingDone() } }
    Column(Modifier.fillMaxSize()) {
        PixelTopBar(title = if (canGoBack) "SERVEUR" else "BIENVENUE", onBack = if (canGoBack) onBack else null)
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (!canGoBack) {
                Text("QUE DES WATTS", style = PxText.TitleL.copy(color = Px.Yellow))
                Text(
                    "Reliez l'appli au site : scannez le QR code d'appairage reçu (chacun le sien), ou saisissez l'adresse du serveur et le jeton d'appareil.",
                    style = PxText.Body,
                )
            }
            if (pairing != null) {
                PixelPanel(Modifier.fillMaxWidth(), border = Px.Yellow) {
                    Text("APPAIRAGE", style = PxText.TitleS.copy(color = Px.Yellow))
                    Text(
                        "Relier l'appli au serveur ${pairing.host} ? Le jeton d'appareil sera récupéré tout seul (code à usage unique du QR code). " +
                            "Un autre téléphone déjà relié à cette personne sera déconnecté.",
                        style = PxText.Body,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                    Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        PixelButton(
                            text = if (vm.pairing) "…" else "RELIER",
                            onClick = { vm.pair(pairing, onPairingDone, onSaved) },
                            enabled = !vm.pairing,
                            color = Px.Green,
                            modifier = Modifier.weight(1f),
                        )
                        PixelButton(
                            text = "IGNORER",
                            onClick = onPairingDone,
                            enabled = !vm.pairing,
                            color = Px.Purple,
                            textColor = Px.White,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            } else if (pairingInvalid) {
                Banner("✗ Lien d'appairage illisible : affichez un nouveau QR code dans l'admin du site (PERSONNES → TÉLÉPHONE).", color = Px.Red)
            } else {
                Text(
                    "Plus simple : dans l'admin du site, PERSONNES → TÉLÉPHONE, affichez le QR code de la personne et scannez-le avec l'appareil photo du téléphone.",
                    style = PxText.BodyS,
                )
            }
            PixelPanel(Modifier.fillMaxWidth()) {
                PixelTextField(
                    value = vm.url,
                    onValueChange = { vm.url = it },
                    label = "ADRESSE DU SERVEUR",
                    placeholder = "velo.mondomaine.fr",
                    keyboardType = KeyboardType.Uri,
                )
                PixelTextField(
                    value = vm.token,
                    onValueChange = { vm.token = it },
                    label = "JETON D'APPAREIL",
                    modifier = Modifier.padding(top = 12.dp),
                    keyboardType = KeyboardType.Password,
                    visualTransformation = if (showToken) VisualTransformation.None else PasswordVisualTransformation(),
                    trailing = { PixelLink(if (showToken) "MASQUER" else "VOIR", { showToken = !showToken }) },
                )
                Text(
                    "Le jeton est chiffré sur le téléphone par une clé du Keystore Android.",
                    style = PxText.BodyS,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
            vm.result?.let { (ok, message) ->
                Banner(if (ok) "✓ $message" else "✗ $message", color = if (ok) Px.Green else Px.Red)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                PixelButton(
                    text = if (vm.testing) "TEST…" else "TESTER LA CONNEXION",
                    onClick = vm::test,
                    enabled = !vm.testing,
                    color = Px.Purple,
                    textColor = Px.White,
                    modifier = Modifier.weight(1f),
                )
                PixelButton(
                    text = if (vm.saving) "…" else "ENREGISTRER",
                    onClick = { vm.save(onSaved) },
                    enabled = !vm.saving,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}
