package fr.pixelride.app.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import fr.pixelride.core.recording.ActiveRecording
import fr.pixelride.core.upload.UploadLoop
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.settingsStore: DataStore<Preferences> by preferencesDataStore(name = "settings")

/** Réglages de l'application (le jeton y est stocké chiffré). */
data class AppSettings(
    val serverUrl: String = "",
    val encryptedToken: String = "",
    /** Intervalle d'envoi des lots (2 à 30 s). */
    val uploadIntervalS: Int = 5,
    /** Lecture vocale des messages (désactivée par défaut). */
    val ttsEnabled: Boolean = false,
    val activeRecording: ActiveRecording? = null,
    val batteryPromptShown: Boolean = false,
) {
    val isConfigured: Boolean get() = serverUrl.isNotBlank() && encryptedToken.isNotBlank()
}

class SettingsRepository(context: Context, private val tokens: SecureTokenStore) {
    private val store = context.applicationContext.settingsStore

    private object Keys {
        val SERVER_URL = stringPreferencesKey("server_url")
        val TOKEN = stringPreferencesKey("device_token_enc")
        val INTERVAL = intPreferencesKey("upload_interval_s")
        val TTS = booleanPreferencesKey("tts_enabled")
        val ACTIVE = stringPreferencesKey("active_recording")
        val BATTERY_PROMPT = booleanPreferencesKey("battery_prompt_shown")
    }

    val settings: Flow<AppSettings> = store.data.map { p ->
        AppSettings(
            serverUrl = p[Keys.SERVER_URL].orEmpty(),
            encryptedToken = p[Keys.TOKEN].orEmpty(),
            uploadIntervalS = (p[Keys.INTERVAL] ?: 5).coerceIn(MIN_INTERVAL_S, MAX_INTERVAL_S),
            ttsEnabled = p[Keys.TTS] ?: false,
            activeRecording = ActiveRecording.fromJson(p[Keys.ACTIVE]),
            batteryPromptShown = p[Keys.BATTERY_PROMPT] ?: false,
        )
    }

    suspend fun current(): AppSettings = settings.first()

    /** Jeton en clair (déchiffré à la demande, jamais conservé ailleurs qu'en mémoire). */
    suspend fun token(): String? = tokens.decrypt(current().encryptedToken)

    suspend fun saveServer(url: String, token: String) {
        val encrypted = tokens.encrypt(token)
        store.edit {
            it[Keys.SERVER_URL] = url
            it[Keys.TOKEN] = encrypted
        }
    }

    suspend fun setUploadInterval(seconds: Int) {
        store.edit { it[Keys.INTERVAL] = seconds.coerceIn(MIN_INTERVAL_S, MAX_INTERVAL_S) }
    }

    suspend fun setTtsEnabled(enabled: Boolean) {
        store.edit { it[Keys.TTS] = enabled }
    }

    suspend fun setBatteryPromptShown() {
        store.edit { it[Keys.BATTERY_PROMPT] = true }
    }

    suspend fun setActiveRecording(recording: ActiveRecording?) {
        store.edit {
            if (recording == null) it.remove(Keys.ACTIVE) else it[Keys.ACTIVE] = recording.toJson()
        }
    }

    /** Modifie l'enregistrement en cours s'il s'agit toujours de la même session. */
    suspend fun updateActiveRecording(sessionId: String, transform: (ActiveRecording) -> ActiveRecording): ActiveRecording? {
        var result: ActiveRecording? = null
        store.edit { prefs ->
            val current = ActiveRecording.fromJson(prefs[Keys.ACTIVE])
            if (current != null && current.sessionId == sessionId) {
                val updated = transform(current)
                prefs[Keys.ACTIVE] = updated.toJson()
                result = updated
            }
        }
        return result
    }

    /** Efface l'enregistrement en cours s'il correspond à cette session. */
    suspend fun clearActiveRecording(sessionId: String) {
        store.edit { prefs ->
            if (ActiveRecording.fromJson(prefs[Keys.ACTIVE])?.sessionId == sessionId) prefs.remove(Keys.ACTIVE)
        }
    }

    companion object {
        const val MIN_INTERVAL_S = (UploadLoop.MIN_INTERVAL_MS / 1000).toInt()
        const val MAX_INTERVAL_S = (UploadLoop.MAX_INTERVAL_MS / 1000).toInt()
    }
}
