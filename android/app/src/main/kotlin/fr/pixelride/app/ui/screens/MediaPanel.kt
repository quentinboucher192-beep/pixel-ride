package fr.pixelride.app.ui.screens

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.work.WorkInfo
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.media.MediaPrep
import fr.pixelride.app.media.MediaRepository
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelDialog
import fr.pixelride.app.ui.components.PixelLink
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTextField
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.model.MediaLimits
import fr.pixelride.core.recording.ActiveRecording
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Prise vidéo limitée à [MediaPrep.VIDEO_MAX_S] s par l'appli Appareil photo (si elle respecte la consigne). */
private class CaptureShortVideo : ActivityResultContracts.CaptureVideo() {
    override fun createIntent(context: Context, input: Uri): Intent = super.createIntent(context, input)
        .putExtra(MediaStore.EXTRA_DURATION_LIMIT, MediaPrep.VIDEO_MAX_S)
        .putExtra(MediaStore.EXTRA_SIZE_LIMIT, MediaLimits.MAX_VIDEO_BYTES * 9 / 10)
}

/** Photo ou vidéo envoyée pendant cette sortie (d'après la file d'envoi). */
data class SentMedia(val messageId: String, val video: Boolean, val caption: String, val t: Long)

@OptIn(ExperimentalCoroutinesApi::class)
class MediaViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container
    private val sessionId = MutableStateFlow<String?>(null)

    data class Ui(val busy: Boolean = false, val error: String? = null, val info: String? = null, val removed: Set<String> = emptySet())

    private val mutable = MutableStateFlow(Ui())
    val ui: StateFlow<Ui> = mutable.asStateFlow()

    val works: StateFlow<List<WorkInfo>> = sessionId
        .flatMapLatest { sid -> if (sid == null) flowOf(emptyList()) else container.media.observe(sid) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun bind(sid: String) {
        if (sessionId.value != sid) {
            sessionId.value = sid
            mutable.value = Ui()
        }
    }

    fun newCapture(video: Boolean): Pair<File, Uri> = container.media.newCapture(video)

    fun showError(text: String) = mutable.update { it.copy(error = text, info = null) }

    /** Prise de vue terminée : heure de l'enregistrement du fichier (sinon maintenant). */
    fun sendCapture(rec: ActiveRecording, file: File, video: Boolean, launchedAt: Long, caption: String, onQueued: () -> Unit) {
        val now = System.currentTimeMillis()
        val t = file.lastModified().takeIf { it in launchedAt..now } ?: now
        launchQueue(onQueued) {
            container.media.enqueueCapture(rec.sessionId, file, video, t, caption.trim())
            null
        }
    }

    /** Fichier de la galerie : refusé s'il a été pris avant la sortie (le serveur le refuserait aussi). */
    fun sendPicked(rec: ActiveRecording, uri: Uri, caption: String, onQueued: () -> Unit) {
        val media = container.media
        launchQueue(onQueued) {
            val now = System.currentTimeMillis()
            val (t, video) = withContext(Dispatchers.IO) { (media.takenAt(uri) ?: now) to media.isVideo(uri) }
            if (t < rec.startedAt - HOUR_MS) {
                "Ce fichier a été pris avant la sortie (le ${Fmt.date(t)} à ${Fmt.clock(t)}) : seules les photos et vidéos de la sortie peuvent être envoyées."
            } else {
                media.enqueuePicked(rec.sessionId, uri, video, t.coerceAtMost(now), caption.trim())
                null
            }
        }
    }

    /** [block] renvoie un message d'erreur, ou null si le fichier a rejoint la file d'envoi. */
    private fun launchQueue(onQueued: () -> Unit, block: suspend () -> String?) {
        mutable.update { it.copy(busy = true, error = null, info = null) }
        viewModelScope.launch {
            try {
                val error = block()
                if (error != null) {
                    mutable.update { it.copy(busy = false, error = error) }
                    return@launch
                }
                onQueued()
                mutable.update { it.copy(busy = false, info = "Ajoutée à la file d'envoi : elle part dès que le réseau est là.") }
            } catch (e: IOException) {
                mutable.update { it.copy(busy = false, error = "Fichier impossible à lire : ${e.message ?: "erreur inconnue"}") }
            } catch (e: SecurityException) {
                mutable.update { it.copy(busy = false, error = "Accès au fichier refusé.") }
            }
        }
    }

    /** Retire une photo ou une vidéo envoyée : elle disparaît du direct, du replay et de la carte. */
    fun remove(item: SentMedia) {
        mutable.update { it.copy(busy = true, error = null, info = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                mutable.update { it.copy(busy = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                api.deleteMedia(item.messageId)
                container.db.messageDao().deleteById(item.messageId)
                mutable.update { it.copy(busy = false, removed = it.removed + item.messageId, info = "${if (item.video) "Vidéo retirée" else "Photo retirée"} du direct.") }
            } catch (e: ApiException) {
                val gone = (e as? ApiException.Http)?.code == 404
                mutable.update {
                    if (gone) it.copy(busy = false, removed = it.removed + item.messageId) else it.copy(busy = false, error = e.userMessage)
                }
            }
        }
    }

    private companion object {
        const val HOUR_MS = 3_600_000L
    }
}

/**
 * Bouton 📷 de la sortie : photo ou vidéo (appli Appareil photo du téléphone) ou fichier de la galerie,
 * placé sur la carte du direct là où il a été pris et dans le replay. [canCapture] : sortie en cours
 * (après l'arrivée, seule la galerie reste proposée, pendant 48 h).
 */
@Composable
fun MediaPanel(rec: ActiveRecording, canCapture: Boolean, modifier: Modifier = Modifier) {
    val vm: MediaViewModel = viewModel()
    LaunchedEffect(rec.sessionId) { vm.bind(rec.sessionId) }
    val ui by vm.ui.collectAsStateWithLifecycle()
    val works by vm.works.collectAsStateWithLifecycle()
    var caption by rememberSaveable { mutableStateOf("") }
    // Fichier de la prise en cours (gardé si Android recrée l'écran pendant que l'appareil photo est ouvert).
    var capturePath by rememberSaveable { mutableStateOf<String?>(null) }
    var captureStartedAt by rememberSaveable { mutableLongStateOf(0L) }
    var confirmRemove by remember { mutableStateOf<SentMedia?>(null) }

    fun onCaptured(ok: Boolean, video: Boolean) {
        val file = capturePath?.let(::File)
        capturePath = null
        if (file == null) return
        if (ok && file.length() > 0) {
            vm.sendCapture(rec, file, video, captureStartedAt, caption) { caption = "" }
        } else {
            file.delete()
        }
    }
    val photoLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { onCaptured(it, video = false) }
    val videoLauncher = rememberLauncherForActivityResult(CaptureShortVideo()) { onCaptured(it, video = true) }
    val pickLauncher = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) vm.sendPicked(rec, uri, caption) { caption = "" }
    }

    fun capture(video: Boolean) {
        val (file, uri) = vm.newCapture(video)
        capturePath = file.path
        captureStartedAt = System.currentTimeMillis()
        try {
            if (video) videoLauncher.launch(uri) else photoLauncher.launch(uri)
        } catch (e: ActivityNotFoundException) {
            capturePath = null
            file.delete()
            vm.showError("Aucune appli Appareil photo sur ce téléphone : utilisez GALERIE.")
        }
    }

    confirmRemove?.let { item ->
        PixelDialog(
            title = if (item.video) "RETIRER LA VIDÉO ?" else "RETIRER LA PHOTO ?",
            text = "Elle disparaîtra du direct, de la carte et du replay, et le fichier sera supprimé du serveur.",
            confirmText = "RETIRER",
            confirmColor = Px.Red,
            onConfirm = {
                confirmRemove = null
                vm.remove(item)
            },
            onDismiss = { confirmRemove = null },
            dismissText = "GARDER",
        )
    }

    val running = works.filter { it.state == WorkInfo.State.ENQUEUED || it.state == WorkInfo.State.RUNNING || it.state == WorkInfo.State.BLOCKED }
    val failed = works.filter { it.state == WorkInfo.State.FAILED }.mapNotNull { it.outputData.getString(MediaRepository.KEY_ERROR) }
    val sent = works.filter { it.state == WorkInfo.State.SUCCEEDED }.mapNotNull { w ->
        val id = w.outputData.getString(MediaRepository.KEY_MESSAGE) ?: return@mapNotNull null
        SentMedia(
            id,
            w.outputData.getBoolean(MediaRepository.KEY_VIDEO, false),
            w.outputData.getString(MediaRepository.KEY_CAPTION).orEmpty(),
            w.outputData.getLong(MediaRepository.KEY_T, 0),
        )
    }.filter { it.messageId !in ui.removed }.sortedByDescending { it.t }

    PixelPanel(modifier.fillMaxWidth(), border = Px.Cyan) {
        Text("📷 PHOTOS ET VIDÉOS", style = PxText.TitleS.copy(color = Px.Cyan))
        Text(
            "Placées sur la carte du direct là où vous étiez, et dans le replay. Envoyées réduites, sans données cachées (lieu, appareil).",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 4.dp),
        )
        PixelTextField(
            value = caption,
            onValueChange = { if (it.length <= MediaLimits.MAX_CAPTION_LENGTH) caption = it },
            label = "LÉGENDE, FACULTATIVE (${caption.length}/${MediaLimits.MAX_CAPTION_LENGTH})",
            modifier = Modifier.padding(top = 8.dp),
        )
        if (canCapture) {
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PixelButton("📷 PHOTO", { capture(video = false) }, enabled = !ui.busy, color = Px.Cyan, modifier = Modifier.weight(1f))
                PixelButton("🎬 VIDÉO", { capture(video = true) }, enabled = !ui.busy, color = Px.Cyan, modifier = Modifier.weight(1f))
            }
        }
        PixelButton(
            "🖼 GALERIE",
            { pickLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) },
            enabled = !ui.busy,
            color = Px.Night2,
            textColor = Px.White,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 8.dp),
        )
        Text(
            "Vidéo : les ${MediaPrep.VIDEO_MAX_S} premières secondes, en 720p." +
                if (canCapture) "" else " Après l'arrivée, les photos de la sortie s'ajoutent pendant 48 h.",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 6.dp),
        )
        if (ui.busy) Text("Préparation…", style = PxText.Body.copy(color = Px.Cyan), modifier = Modifier.padding(top = 6.dp))
        if (running.isNotEmpty()) {
            val preparing = running.any { it.progress.getString(MediaRepository.KEY_STEP) == MediaRepository.STEP_PREPARING }
            val n = running.size
            Text(
                (if (preparing) "Réduction puis envoi" else "Envoi") + " de $n fichier${if (n > 1) "s" else ""}…" +
                    if (running.all { it.state == WorkInfo.State.ENQUEUED }) " (en attente du réseau)" else "",
                style = PxText.Body.copy(color = Px.Yellow),
                modifier = Modifier.padding(top = 6.dp),
            )
        }
        ui.error?.let { Text(it, style = PxText.Body.copy(color = Px.Red), modifier = Modifier.padding(top = 6.dp)) }
        failed.lastOrNull()?.let { Text(it, style = PxText.Body.copy(color = Px.Red), modifier = Modifier.padding(top = 6.dp)) }
        ui.info?.let { Text(it, style = PxText.Body.copy(color = Px.Green), modifier = Modifier.padding(top = 6.dp)) }
        if (sent.isNotEmpty()) {
            Text("ENVOYÉES (${sent.size})", style = PxText.Label, modifier = Modifier.padding(top = 10.dp))
            sent.forEach { item ->
                Row(Modifier.fillMaxWidth().padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "${if (item.video) "🎬" else "📷"} ${Fmt.clock(item.t)}${if (item.caption.isNotBlank()) " · ${item.caption}" else ""}",
                        style = PxText.Body,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = 8.dp),
                    )
                    PixelLink("RETIRER", { if (!ui.busy) confirmRemove = item }, color = Px.Red)
                }
            }
        }
    }
}
