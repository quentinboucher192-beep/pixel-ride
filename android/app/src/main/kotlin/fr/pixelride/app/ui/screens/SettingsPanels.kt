package fr.pixelride.app.ui.screens

import android.Manifest
import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelDialog
import fr.pixelride.app.ui.components.PixelLink
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTextField
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.app.util.GarminWatch
import fr.pixelride.app.util.Perms
import fr.pixelride.app.util.openUrl
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.api.PixelRideApi
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.model.StravaStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

// ---------------------------------------------------------------------------------------------
// MONTRE GARMIN : détection de tout ce qui relie les notifications à la montre.

@Composable
fun WatchPanel() {
    val context = LocalContext.current
    var refresh by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        refresh++
        onPauseOrDispose { }
    }
    val report = remember(refresh) { GarminWatch.detect(context) }
    val checkedAt = remember(refresh) { System.currentTimeMillis() }
    val btLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        refresh++
        if (!granted) Perms.launch(context, Perms.appDetailsIntent(context))
    }

    PixelPanel(Modifier.fillMaxWidth(), border = Px.Blue) {
        Text("MONTRE GARMIN", style = PxText.TitleS.copy(color = Px.Blue))
        val watch = report.connectedDevice
        val (headline, color) = when {
            watch != null -> "✓ Montre connectée : ${watch.name}" to Px.Green
            report.devices.isNotEmpty() ->
                "Montre appairée : ${report.devices.joinToString { it.name }}, mais pas connectée en ce moment (Bluetooth, distance, Garmin Connect ouvert ?)." to Px.Orange
            !report.bluetoothPermission -> "Autorisez « Appareils à proximité » pour détecter la montre." to Px.Orange
            report.bluetoothOn == null -> "Ce téléphone n'a pas de Bluetooth." to Px.Orange
            report.bluetoothOn == false -> "Bluetooth désactivé : la montre ne peut pas recevoir les messages." to Px.Orange
            else -> "Aucune montre Garmin appairée avec ce téléphone." to Px.Orange
        }
        Text(headline, style = PxText.Body.copy(color = color), modifier = Modifier.padding(top = 6.dp))
        PermissionRow("Garmin Connect installé", "c'est lui qui relaie les notifications vers la montre", report.connectInstalled) {
            Perms.launch(context, GarminWatch.installIntent(), GarminWatch.installWebIntent())
        }
        PermissionRow(
            "Garmin Connect lit les notifications",
            "Accès aux notifications → Garmin Connect",
            report.connectReadsNotifications,
            enabled = report.connectInstalled,
        ) { Perms.launch(context, GarminWatch.notificationAccessIntent(), GarminWatch.connectDetailsIntent()) }
        PermissionRow(
            "Garmin Connect sans optimisation de batterie",
            "évite qu'Android coupe le relais pendant la sortie",
            report.connectBatteryOk,
            enabled = report.connectInstalled,
        ) { Perms.launch(context, GarminWatch.connectDetailsIntent(), Perms.batteryOptimizationSettingsIntent()) }
        PermissionRow(
            "Bluetooth",
            if (report.bluetoothPermission) "activé, pour parler à la montre" else "« Appareils à proximité » : pour détecter la montre",
            report.bluetoothPermission && report.bluetoothOn == true,
        ) {
            if (!report.bluetoothPermission && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                btLauncher.launch(Manifest.permission.BLUETOOTH_CONNECT)
            } else {
                Perms.launch(context, GarminWatch.bluetoothSettingsIntent())
            }
        }
        PermissionRow(
            "Montre appairée et connectée",
            report.devices.takeIf { it.isNotEmpty() }?.joinToString { it.name + if (it.connected) " (connectée)" else " (hors de portée)" }
                ?: "appairez-la depuis Garmin Connect",
            watch != null,
            enabled = report.bluetoothPermission,
        ) {
            val open = GarminWatch.openConnectIntent(context)
            if (open != null) Perms.launch(context, open) else Perms.launch(context, GarminWatch.bluetoothSettingsIntent())
        }
        PixelButton(
            "DÉTECTER LA MONTRE",
            { refresh++ },
            color = Px.Blue,
            textColor = Px.White,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 10.dp),
        )
        Text("Dernière détection : ${Fmt.clock(checkedAt)}", style = PxText.BodyS, modifier = Modifier.padding(top = 4.dp))
        Text(
            "À régler dans Garmin Connect (non lisible depuis cette appli) : Appareils → votre montre → Notifications, " +
                "affichées pendant l'activité, Que des watts cochée. Puis ENVOYER UN MESSAGE TEST.",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 6.dp),
        )
    }
}

// ---------------------------------------------------------------------------------------------
// STRAVA : clés de l'application Strava, liaison du compte, envoi automatique.

class StravaViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    data class Ui(
        val status: StravaStatus? = null,
        val loading: Boolean = true,
        val busy: Boolean = false,
        val error: String? = null,
        val info: String? = null,
    )

    private val mutable = MutableStateFlow(Ui())
    val ui: StateFlow<Ui> = mutable.asStateFlow()

    private fun run(success: String? = null, block: suspend (PixelRideApi) -> StravaStatus?) {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true, error = null, info = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                mutable.update { it.copy(busy = false, loading = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                val st = block(api)
                mutable.update { it.copy(status = st ?: it.status, busy = false, loading = false, info = success) }
            } catch (e: ApiException) {
                mutable.update { it.copy(busy = false, loading = false, error = e.userMessage) }
            }
        }
    }

    fun refresh() = run { it.stravaStatus() }

    fun saveKeys(clientId: String, secret: String) = run("Clés enregistrées : reliez maintenant votre compte.") { it.saveStravaApp(clientId.trim(), secret.trim()) }

    fun link(open: (String) -> Unit) = run {
        open(it.stravaLinkUrl())
        null
    }

    fun unlink() = run("Compte Strava délié.") { it.unlinkStrava() }

    fun setRides(on: Boolean) = run { it.setStravaPrefs(rides = on) }

    fun setSims(on: Boolean) = run { it.setStravaPrefs(sims = on) }
}

@Composable
fun StravaPanel() {
    val vm: StravaViewModel = viewModel()
    val ui by vm.ui.collectAsStateWithLifecycle()
    val context = LocalContext.current
    // Retour du navigateur après la liaison : on relit l'état.
    LifecycleResumeEffect(Unit) {
        vm.refresh()
        onPauseOrDispose { }
    }
    var editKeys by remember { mutableStateOf(false) }
    var clientId by remember { mutableStateOf("") }
    var secret by remember { mutableStateOf("") }
    var confirmUnlink by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf<String?>(null) }
    val st = ui.status

    if (confirmUnlink) {
        PixelDialog(
            title = "DÉLIER STRAVA ?",
            text = "Les prochaines sorties ne seront plus envoyées sur Strava. Les activités déjà créées restent sur Strava.",
            confirmText = "DÉLIER",
            confirmColor = Px.Red,
            onConfirm = {
                confirmUnlink = false
                vm.unlink()
            },
            onDismiss = { confirmUnlink = false },
        )
    }

    PixelPanel(Modifier.fillMaxWidth(), border = Px.Orange) {
        Text("STRAVA", style = PxText.TitleS.copy(color = Px.Orange))
        Text(
            "À la fin de chaque sortie, le serveur crée l'activité sur Strava : trace, description (parcours, temps, vitesses, " +
                "montées, kcal, messages des amis, lien du replay). Les simulations arrivées au bout partent en « sortie virtuelle ».",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 6.dp),
        )
        ui.error?.let { Text(it, style = PxText.Body.copy(color = Px.Red), modifier = Modifier.padding(top = 8.dp)) }
        ui.info?.let { Text(it, style = PxText.Body.copy(color = Px.Green), modifier = Modifier.padding(top = 8.dp)) }
        if (st == null) {
            Text(if (ui.loading) "Chargement…" else "État de Strava indisponible.", style = PxText.Body, modifier = Modifier.padding(top = 8.dp))
            if (!ui.loading) {
                PixelButton("RÉESSAYER", vm::refresh, enabled = !ui.busy, modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
            }
            return@PixelPanel
        }
        if (!st.configured || editKeys) {
            Text(
                "1. Sur strava.com/settings/api, créez une application (nom et site au choix).\n" +
                    "2. « Domaine du rappel pour l'autorisation » (Authorization Callback Domain) : exactement ${st.callbackDomain}, sans https:// ni www.\n" +
                    "3. Copiez ici le Client ID et le Client Secret.",
                style = PxText.Body,
                modifier = Modifier.padding(top = 8.dp),
            )
            PixelLink("OUVRIR STRAVA.COM/SETTINGS/API", { openUrl(context, "https://www.strava.com/settings/api") }, color = Px.Orange)
            PixelLink("COPIER « ${st.callbackDomain} »", { copied = copyText(context, st.callbackDomain) }, color = Px.Orange)
            copied?.let { Text(it, style = PxText.BodyS.copy(color = Px.Green)) }
            PixelTextField(
                value = clientId,
                onValueChange = { v -> clientId = v.filter(Char::isDigit).take(12) },
                label = "Client ID",
                keyboardType = KeyboardType.Number,
                modifier = Modifier.padding(top = 6.dp),
            )
            PixelTextField(
                value = secret,
                onValueChange = { v -> secret = v.filter(Char::isLetterOrDigit).take(100) },
                label = "Client Secret",
                placeholder = if (st.configured) "inchangé si vide" else null,
                visualTransformation = PasswordVisualTransformation(),
                keyboardType = KeyboardType.Password,
                modifier = Modifier.padding(top = 6.dp),
            )
            Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PixelButton(
                    "ENREGISTRER LES CLÉS",
                    {
                        vm.saveKeys(clientId, secret)
                        secret = ""
                        editKeys = false
                    },
                    enabled = !ui.busy && clientId.isNotBlank() && (st.configured || secret.isNotBlank()),
                    color = Px.Green,
                    modifier = Modifier.weight(1f),
                )
                if (st.configured) {
                    PixelButton("ANNULER", { editKeys = false }, color = Px.Night2, textColor = Px.Light, modifier = Modifier.weight(1f))
                }
            }
        }
        if (st.configured) {
            if (st.linked) {
                Text(
                    "✓ Relié : ${st.athleteName ?: "compte Strava"}" + (st.linkedAt?.let { " (depuis le ${Fmt.date(it)})" } ?: ""),
                    style = PxText.Body.copy(color = Px.Green),
                    modifier = Modifier.padding(top = 10.dp),
                )
                if (!st.canUpload) {
                    Text(
                        "Le droit « Importer vos activités » manque : reliez de nouveau le compte.",
                        style = PxText.Body.copy(color = Px.Orange),
                    )
                }
            } else {
                Text("✗ Compte non relié (application n° ${st.clientId ?: "?"})", style = PxText.Body.copy(color = Px.Orange), modifier = Modifier.padding(top = 10.dp))
            }
            PixelButton(
                if (st.linked) "RELIER DE NOUVEAU" else "RELIER MON COMPTE STRAVA",
                { vm.link { url -> openUrl(context, url) } },
                enabled = !ui.busy,
                color = Px.Orange,
                textColor = Px.Night0,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 8.dp),
            )
            if (!st.linked) {
                Text("Laissez cochée « Importer vos activités » sur la page Strava, puis revenez dans l'appli.", style = PxText.BodyS, modifier = Modifier.padding(top = 4.dp))
                Text(
                    "Strava affiche « redirect_uri invalid » ? Sur strava.com/settings/api → Modifier, « Domaine du rappel pour " +
                        "l'autorisation » doit contenir exactement ${st.callbackDomain} : sans https://, sans www., sans / à la fin. " +
                        "Le Client ID de cette page doit aussi être le n° ${st.clientId ?: "?"}. Enregistrez, puis RELIER de nouveau.",
                    style = PxText.BodyS.copy(color = Px.Orange),
                    modifier = Modifier.padding(top = 6.dp),
                )
                PixelLink("COPIER « ${st.callbackDomain} »", { copied = copyText(context, st.callbackDomain) }, color = Px.Orange)
                PixelLink("OUVRIR STRAVA.COM/SETTINGS/API", { openUrl(context, "https://www.strava.com/settings/api") }, color = Px.Orange)
                copied?.let { Text(it, style = PxText.BodyS.copy(color = Px.Green)) }
            }
            YesNoRow("Envoyer mes vraies sorties", st.prefs.rides, enabled = !ui.busy) { vm.setRides(it) }
            YesNoRow("Envoyer les simulations arrivées au bout", st.prefs.sims, enabled = !ui.busy) { vm.setSims(it) }
            Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (st.linked) {
                    PixelButton("DÉLIER", { confirmUnlink = true }, enabled = !ui.busy, color = Px.Red, textColor = Px.White, modifier = Modifier.weight(1f))
                }
                if (!editKeys) {
                    PixelButton(
                        "CHANGER LES CLÉS",
                        {
                            clientId = st.clientId.orEmpty()
                            editKeys = true
                        },
                        color = Px.Night2,
                        textColor = Px.Light,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
        Text("GARMIN CONNECT", style = PxText.TitleS.copy(color = Px.Blue), modifier = Modifier.padding(top = 14.dp))
        Text(
            "Garmin ne permet pas aux particuliers d'envoyer des activités par programme : HISTORIQUE → bouton GPX de la sortie, " +
                "puis connect.garmin.com → Importer des données. Ne le faites pas si votre montre a déjà enregistré la sortie.",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 4.dp),
        )
    }
}

/** Ligne « libellé … OUI / NON ». */
/** Copie dans le presse-papiers ; renvoie le message de confirmation. */
private fun copyText(context: Context, text: String): String {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Que des watts", text))
    return "Copié : $text"
}

@Composable
internal fun YesNoRow(label: String, value: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 8.dp)) {
            Text(label, style = PxText.Body)
        }
        PixelButton(
            if (value) "OUI" else "NON",
            { onChange(!value) },
            enabled = enabled,
            color = if (value) Px.Green else Px.Night2,
            textColor = if (value) Px.Night0 else Px.Light,
            modifier = Modifier.width(96.dp),
        )
    }
}
