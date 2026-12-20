package fr.pixelride.app.ui.screens

import android.app.Application
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.ui.platform.LocalContext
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
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.api.PixelRideApi
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.format.ParisTime
import fr.pixelride.core.model.AnnounceLimits
import fr.pixelride.core.model.Announcement
import java.time.LocalDate
import java.time.LocalTime
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Sorties annoncées par la personne de ce téléphone (« samedi 9 h, parcours X »). */
class AnnounceViewModel(app: Application) : AndroidViewModel(app) {
    private val container = (app as PixelRideApp).container

    data class Ui(
        val list: List<Announcement> = emptyList(),
        val loading: Boolean = true,
        val busy: Boolean = false,
        val error: String? = null,
        val info: String? = null,
    )

    private val mutable = MutableStateFlow(Ui())
    val ui: StateFlow<Ui> = mutable.asStateFlow()

    private fun run(success: String? = null, onDone: () -> Unit = {}, block: suspend (PixelRideApi) -> List<Announcement>) {
        if (mutable.value.busy) return
        mutable.update { it.copy(busy = true, error = null, info = null) }
        viewModelScope.launch {
            val api = container.api()
            if (api == null) {
                mutable.update { it.copy(busy = false, loading = false, error = "Serveur non configuré.") }
                return@launch
            }
            try {
                val list = block(api)
                mutable.update { it.copy(list = list, busy = false, loading = false, info = success) }
                onDone()
            } catch (e: ApiException) {
                mutable.update { it.copy(busy = false, loading = false, error = e.userMessage) }
            }
        }
    }

    fun refresh() = run { it.announcements() }

    fun announce(routeId: String, startsAt: Long, note: String, notify: Boolean, onDone: () -> Unit) {
        ParisTime.check(startsAt, System.currentTimeMillis())?.let { msg ->
            mutable.update { it.copy(error = msg, info = null) }
            return
        }
        run(
            success = if (notify) "Sortie annoncée : les amis abonnés sont prévenus." else "Sortie annoncée sur le site.",
            onDone = onDone,
        ) { it.announce(routeId, startsAt, note, notify) }
    }

    fun delete(id: String) = run(success = "Annonce supprimée.") { it.deleteAnnouncement(id) }
}

/**
 * Annonce d'une sortie sur ce parcours : jour et heure de départ (heure française), un mot, alertes
 * des amis abonnés. Affichée sur le site (accueil, page perso, page du parcours) avec un compte à rebours.
 */
@Composable
fun AnnouncePanel(routeId: String, modifier: Modifier = Modifier) {
    val vm: AnnounceViewModel = viewModel()
    val ui by vm.ui.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var open by rememberSaveable { mutableStateOf(false) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var day by rememberSaveable { mutableStateOf(ParisTime.tomorrow(System.currentTimeMillis()).toString()) }
    var time by rememberSaveable { mutableStateOf("09:00") }
    var note by rememberSaveable { mutableStateOf("") }
    var notify by rememberSaveable { mutableStateOf(true) }
    var confirmDelete by remember { mutableStateOf<Announcement?>(null) }
    LifecycleResumeEffect(Unit) {
        vm.refresh()
        onPauseOrDispose { }
    }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            now = System.currentTimeMillis()
        }
    }
    val date = LocalDate.parse(day)
    val clock = LocalTime.parse(time)
    val startsAt = ParisTime.at(date, clock)
    val mine = ui.list.filter { it.routeId == routeId }.sortedBy { it.startsAt }

    confirmDelete?.let { a ->
        PixelDialog(
            title = "SUPPRIMER L'ANNONCE ?",
            text = "La sortie du ${ParisTime.whenText(a.startsAt, now)} ne sera plus affichée sur le site et les rappels prévus seront annulés.",
            confirmText = "SUPPRIMER",
            confirmColor = Px.Red,
            onConfirm = {
                confirmDelete = null
                vm.delete(a.id)
            },
            onDismiss = { confirmDelete = null },
            dismissText = "GARDER",
        )
    }

    PixelPanel(modifier.fillMaxWidth(), border = Px.Green) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("📅 ANNONCER UNE SORTIE", style = PxText.TitleS.copy(color = Px.Green), modifier = Modifier.weight(1f))
            PixelLink(if (open) "FERMER" else "OUVRIR", { open = !open }, color = Px.Green)
        }
        Text(
            "Visible de tous sur le site (accueil, page perso, page du parcours) avec un compte à rebours.",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 4.dp),
        )
        if (ui.loading && mine.isEmpty()) Text("Chargement…", style = PxText.BodyS, modifier = Modifier.padding(top = 6.dp))
        mine.forEach { a ->
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(end = 8.dp)) {
                    Text(ParisTime.whenText(a.startsAt, now), style = PxText.Body.copy(color = Px.White))
                    Text(ParisTime.countdown(a.startsAt, now) + if (a.notify) " · amis prévenus" else "", style = PxText.BodyS.copy(color = Px.Yellow))
                    if (a.note.isNotBlank()) Text("« ${a.note} »", style = PxText.BodyS)
                }
                PixelLink("SUPPRIMER", { if (!ui.busy) confirmDelete = a }, color = Px.Red)
            }
        }
        ui.error?.let { Text(it, style = PxText.Body.copy(color = Px.Red), modifier = Modifier.padding(top = 6.dp)) }
        ui.info?.let { Text(it, style = PxText.Body.copy(color = Px.Green), modifier = Modifier.padding(top = 6.dp)) }
        if (!open) return@PixelPanel

        Text("DÉPART (HEURE FRANÇAISE)", style = PxText.Label, modifier = Modifier.padding(top = 10.dp))
        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PixelButton(
                "📆 ${Fmt.date(startsAt, ParisTime.ZONE)}",
                {
                    DatePickerDialog(context, { _, y, m, d -> day = LocalDate.of(y, m + 1, d).toString() }, date.year, date.monthValue - 1, date.dayOfMonth).apply {
                        val today = System.currentTimeMillis()
                        datePicker.minDate = today - 86_400_000L
                        datePicker.maxDate = today + AnnounceLimits.MAX_LEAD_MS
                    }.show()
                },
                color = Px.Night2,
                textColor = Px.White,
                modifier = Modifier.weight(1f),
            )
            PixelButton(
                "🕘 ${Fmt.clock(startsAt, ParisTime.ZONE)}",
                { TimePickerDialog(context, { _, h, min -> time = LocalTime.of(h, min).toString() }, clock.hour, clock.minute, true).show() },
                color = Px.Night2,
                textColor = Px.White,
                modifier = Modifier.weight(1f),
            )
        }
        Text("Départ ${ParisTime.whenText(startsAt, now)} (${ParisTime.countdown(startsAt, now)}).", style = PxText.BodyS, modifier = Modifier.padding(top = 6.dp))
        PixelTextField(
            value = note,
            onValueChange = { if (it.length <= AnnounceLimits.MAX_NOTE_LENGTH) note = it },
            label = "UN MOT, FACULTATIF (${note.length}/${AnnounceLimits.MAX_NOTE_LENGTH})",
            placeholder = "Café au sommet, rythme cool…",
            modifier = Modifier.padding(top = 8.dp),
            singleLine = false,
        )
        YesNoRow("Prévenir les amis abonnés (maintenant, la veille à 19 h et une heure avant)", notify, enabled = !ui.busy) { notify = it }
        PixelButton(
            if (ui.busy) "…" else "📅 ANNONCER",
            {
                vm.announce(routeId, startsAt, note, notify) {
                    note = ""
                    open = false
                }
            },
            enabled = !ui.busy,
            color = Px.Green,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 10.dp),
        )
    }
}
