package fr.pixelride.app.ui.screens

import android.Manifest
import android.app.Application
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.BuildConfig
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.data.AppSettings
import fr.pixelride.app.data.SettingsRepository
import fr.pixelride.app.notify.Notifier
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTopBar
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.app.util.Perms
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.model.ChatMessage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class SettingsViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    data class TestResult(val running: Boolean = false, val ok: Boolean? = null, val text: String? = null)

    val settings: StateFlow<AppSettings?> = container.settings.settings
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    private val mutableTest = MutableStateFlow(TestResult())
    val test: StateFlow<TestResult> = mutableTest.asStateFlow()

    fun setInterval(seconds: Int) {
        viewModelScope.launch { container.settings.setUploadInterval(seconds) }
    }

    fun setTts(enabled: Boolean) {
        viewModelScope.launch { container.settings.setTtsEnabled(enabled) }
    }

    /**
     * ENVOYER UN MESSAGE TEST : vérifie la connexion au serveur, puis publie une notification
     * sur le canal « Messages des amis » (celui que Garmin Connect relaie vers la montre).
     */
    fun sendTestMessage() {
        if (mutableTest.value.running) return
        mutableTest.value = TestResult(running = true, text = "Vérification de la connexion…")
        viewModelScope.launch {
            val notifier = container.notifier
            val api = container.api()
            val connection: Pair<Boolean, String> = if (api == null) {
                false to "Serveur ou jeton non configuré."
            } else {
                try {
                    val ping = api.ping()
                    val who = ping.athlete?.name?.takeIf { it.isNotBlank() }?.let { ", téléphone de $it" } ?: ""
                    true to "Connexion OK" + (if (ping.name.isNotBlank()) " (serveur « ${ping.name} »$who)" else "") + "."
                } catch (e: ApiException) {
                    false to "Connexion impossible : ${e.userMessage}"
                }
            }
            if (!notifier.canPost()) {
                mutableTest.value = TestResult(
                    ok = false,
                    text = connection.second + "\nNotifications refusées : autorisez-les ci-dessous pour recevoir les messages.",
                )
                return@launch
            }
            if (!notifier.messagesChannelEnabled()) {
                mutableTest.value = TestResult(
                    ok = false,
                    text = connection.second + "\nLe canal « Messages des amis » est coupé : réactivez-le ci-dessous.",
                )
                return@launch
            }
            val now = System.currentTimeMillis()
            val body = if (connection.first) {
                "Message test : si tu le lis sur ta montre, les messages des amis arriveront aussi. Bonne route !"
            } else {
                "Message test (serveur injoignable pour l'instant) : la chaîne téléphone → montre fonctionne."
            }
            val shown = notifier.showFriendMessage(
                sessionId = null,
                message = ChatMessage(id = "test-$now", author = "Que des watts", text = body, createdAt = now),
            )
            mutableTest.value = if (shown) {
                TestResult(
                    ok = connection.first,
                    text = connection.second + "\nNotification de test publiée sur le canal « Messages des amis ». Vérifiez qu'elle s'affiche sur la montre.",
                )
            } else {
                TestResult(ok = false, text = connection.second + "\nLa notification n'a pas pu être publiée.")
            }
        }
    }
}

@Composable
fun SettingsScreen(onBack: () -> Unit, onEditServer: () -> Unit, onLicenses: () -> Unit) {
    val vm: SettingsViewModel = viewModel()
    val settings by vm.settings.collectAsStateWithLifecycle()
    val test by vm.test.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val notifier = remember { (context.applicationContext as PixelRideApp).container.notifier }

    // Les autorisations peuvent changer dans les réglages du système : on relit au retour.
    var refresh by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        refresh++
        onPauseOrDispose { }
    }
    val fineOk = remember(refresh) { Perms.hasFineLocation(context) }
    val backgroundOk = remember(refresh) { Perms.hasBackgroundLocation(context) }
    val notifOk = remember(refresh) { notifier.canPost() }
    val channelOk = remember(refresh) { notifier.messagesChannelEnabled() }
    val batteryOk = remember(refresh) { Perms.isIgnoringBatteryOptimizations(context) }

    var sendTestAfterPermission by remember { mutableStateOf(false) }
    val notifLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        refresh++
        if (!granted) Perms.launch(context, Perms.notificationSettingsIntent(context), Perms.appDetailsIntent(context))
        if (sendTestAfterPermission) {
            sendTestAfterPermission = false
            vm.sendTestMessage()
        }
    }
    val backgroundLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        refresh++
        if (!granted) Perms.launch(context, Perms.appDetailsIntent(context))
    }
    val fineLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        refresh++
        if (result[Manifest.permission.ACCESS_FINE_LOCATION] != true) Perms.launch(context, Perms.appDetailsIntent(context))
    }

    fun requestNotifications(thenTest: Boolean) {
        if (Build.VERSION.SDK_INT >= 33 && !Perms.hasNotifications(context)) {
            sendTestAfterPermission = thenTest
            notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            Perms.launch(context, Perms.notificationSettingsIntent(context), Perms.appDetailsIntent(context))
        }
    }

    Column(Modifier.fillMaxSize()) {
        PixelTopBar(title = "RÉGLAGES", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val s = settings
            // --- Personne suivie avec ce téléphone, et son poids ---
            PersonPanel()

            // --- Messages et montre ---
            PixelPanel(Modifier.fillMaxWidth(), border = Px.Pink) {
                Text("MESSAGES ET MONTRE", style = PxText.TitleS.copy(color = Px.Pink))
                Text(
                    "Chaque message d'un ami devient une notification du canal « Messages des amis ». " +
                        "Garmin Connect la relaie vers la montre si Que des watts est autorisée dans ses réglages de notifications.",
                    style = PxText.BodyS,
                    modifier = Modifier.padding(top = 6.dp),
                )
                PixelButton(
                    if (test.running) "TEST EN COURS…" else "ENVOYER UN MESSAGE TEST",
                    {
                        if (!notifier.canPost() && Build.VERSION.SDK_INT >= 33 && !Perms.hasNotifications(context)) {
                            requestNotifications(thenTest = true)
                        } else {
                            vm.sendTestMessage()
                        }
                    },
                    enabled = !test.running,
                    color = Px.Pink,
                    textColor = Px.White,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 10.dp),
                )
                test.text?.let { msg ->
                    val color = when (test.ok) {
                        true -> Px.Green
                        false -> Px.Orange
                        null -> Px.Light
                    }
                    Text(msg, style = PxText.Body.copy(color = color), modifier = Modifier.padding(top = 8.dp))
                }
                Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Lecture vocale des messages", style = PxText.Body, modifier = Modifier.weight(1f))
                    val tts = s?.ttsEnabled == true
                    PixelButton(
                        if (tts) "OUI" else "NON",
                        { vm.setTts(!tts) },
                        enabled = s != null,
                        color = if (tts) Px.Green else Px.Night2,
                        textColor = if (tts) Px.Night0 else Px.Light,
                        modifier = Modifier.width(96.dp),
                    )
                }
            }

            // --- Montre Garmin : détection ---
            WatchPanel()

            // --- Alertes des amis (notifications du site) ---
            AlertsPanel(full = true)

            // --- Strava (et Garmin Connect) ---
            StravaPanel()

            // --- Envoi des positions ---
            PixelPanel(Modifier.fillMaxWidth(), border = Px.Cyan) {
                Text("ENVOI DES POSITIONS", style = PxText.TitleS.copy(color = Px.Cyan))
                Text(
                    "Les points GPS (1 par seconde) partent par lots. Plus l'intervalle est court, plus le direct est réactif ; " +
                        "plus il est long, plus la batterie est épargnée. Hors réseau, tout est gardé et renvoyé ensuite.",
                    style = PxText.BodyS,
                    modifier = Modifier.padding(top = 6.dp),
                )
                val interval = s?.uploadIntervalS ?: 5
                Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    PixelButton(
                        "−",
                        { vm.setInterval(interval - 1) },
                        enabled = s != null && interval > SettingsRepository.MIN_INTERVAL_S,
                        modifier = Modifier.width(64.dp),
                    )
                    Text(
                        "1 lot toutes les $interval s",
                        style = PxText.Body.copy(color = Px.White, textAlign = TextAlign.Center),
                        modifier = Modifier.weight(1f),
                    )
                    PixelButton(
                        "+",
                        { vm.setInterval(interval + 1) },
                        enabled = s != null && interval < SettingsRepository.MAX_INTERVAL_S,
                        modifier = Modifier.width(64.dp),
                    )
                }
                Text(
                    "De ${SettingsRepository.MIN_INTERVAL_S} à ${SettingsRepository.MAX_INTERVAL_S} s, appliqué aussitôt (même en cours de sortie).",
                    style = PxText.BodyS,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }

            // --- Autorisations ---
            PixelPanel(Modifier.fillMaxWidth(), border = Px.Yellow) {
                Text("AUTORISATIONS", style = PxText.TitleS.copy(color = Px.Yellow))
                PermissionRow(
                    "Position précise",
                    "indispensable pour enregistrer",
                    fineOk,
                ) { fineLauncher.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)) }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    PermissionRow(
                        "Position « toujours »",
                        "recommandé : permet de relancer l'enregistrement si Android tue l'appli",
                        backgroundOk,
                        enabled = fineOk,
                    ) { backgroundLauncher.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION) }
                }
                PermissionRow("Notifications", "indispensable pour les messages et la montre", notifOk) {
                    requestNotifications(thenTest = false)
                }
                PermissionRow("Canal « Messages des amis »", "doit rester actif (importance haute)", channelOk) {
                    Perms.launch(
                        context,
                        Perms.messagesChannelSettingsIntent(context, Notifier.CHANNEL_MESSAGES),
                        Perms.notificationSettingsIntent(context),
                    )
                }
                PermissionRow("Sans optimisation de batterie", "évite qu'Android coupe l'envoi écran éteint", batteryOk) {
                    Perms.launch(context, Perms.batteryOptimizationIntent(context), Perms.batteryOptimizationSettingsIntent())
                }
            }

            // --- Mise à jour de l'appli ---
            UpdatePanel()

            // --- Serveur ---
            PixelPanel(Modifier.fillMaxWidth(), border = Px.Purple) {
                Text("SERVEUR", style = PxText.TitleS.copy(color = Px.Purple))
                Text(s?.serverUrl?.ifBlank { "non configuré" } ?: "…", style = PxText.Body.copy(color = Px.White), modifier = Modifier.padding(top = 6.dp))
                Text(
                    if (s?.encryptedToken.isNullOrBlank()) "Jeton : absent" else "Jeton : enregistré (chiffré sur le téléphone)",
                    style = PxText.BodyS,
                )
                PixelButton(
                    "MODIFIER LE SERVEUR / LE JETON",
                    onEditServer,
                    color = Px.Purple,
                    textColor = Px.White,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 10.dp),
                )
            }

            // --- À propos ---
            PixelPanel(Modifier.fillMaxWidth()) {
                Text("À PROPOS", style = PxText.TitleS)
                Text("Que des watts ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})", style = PxText.Body, modifier = Modifier.padding(top = 6.dp))
                Text("Cartes © contributeurs OpenStreetMap.", style = PxText.BodyS)
                PixelButton(
                    "LICENCES",
                    onLicenses,
                    color = Px.Night2,
                    textColor = Px.Light,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 10.dp),
                )
            }
        }
    }
}

@Composable
internal fun PermissionRow(
    title: String,
    hint: String,
    ok: Boolean,
    enabled: Boolean = true,
    onFix: () -> Unit,
) {
    val color: Color = if (ok) Px.Green else Px.Orange
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 8.dp)) {
            Text((if (ok) "✓ " else "✗ ") + title, style = PxText.Body.copy(color = color))
            Text(hint, style = PxText.BodyS)
        }
        if (!ok) {
            PixelButton("RÉGLER", onFix, enabled = enabled, color = Px.Yellow, modifier = Modifier.width(110.dp))
        }
    }
}
