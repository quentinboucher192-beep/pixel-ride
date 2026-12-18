package fr.pixelride.core.ws

import fr.pixelride.core.upload.Backoff
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * WebSocket de l'appareil (`/api/device/sessions/:id/ws`) : messages des amis en temps réel.
 *
 * - Reconnexion automatique avec attente croissante (1 s → 60 s), remise à zéro après une
 *   connexion réussie ; [reconnectNow] force un essai immédiat (retour du réseau).
 * - Texte « ping » toutes les [pingIntervalMs] ms ; sans aucune donnée reçue depuis
 *   [staleAfterMs] ms, la connexion est considérée morte et rouverte.
 * - S'arrête définitivement sur `{"type":"stopped"}` ou à l'appel de [stop].
 */
class DeviceSocket(
    private val client: OkHttpClient,
    private val requestFactory: () -> Request,
    private val scope: CoroutineScope,
    private val listener: Listener,
    private val backoff: Backoff = Backoff(initialMs = 1_000, maxMs = 60_000),
    private val pingIntervalMs: Long = 30_000,
    private val staleAfterMs: Long = 75_000,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    interface Listener {
        fun onEvent(event: DeviceEvent)
        fun onConnectionChanged(connected: Boolean) {}

        /** Échec de connexion (ex. 401) ; [code] est le code HTTP de la poignée de main s'il existe. */
        fun onConnectFailure(code: Int?, error: Throwable?) {}
    }

    /** Pas de délai de lecture sur le WebSocket : la surveillance par ping s'en charge. */
    private val wsClient: OkHttpClient = client.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).build()

    private val current = AtomicReference<WebSocket?>(null)
    private val lastReceivedAt = AtomicLong(0)
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private var loopJob: Job? = null

    @Volatile
    private var stopped = false

    @Volatile
    var isConnected: Boolean = false
        private set

    fun start() {
        if (loopJob?.isActive == true) return
        stopped = false
        loopJob = scope.launch { loop() }
    }

    /** Ferme la connexion et arrête les reconnexions. */
    fun stop() {
        stopped = true
        current.getAndSet(null)?.close(1000, "fin")
        loopJob?.cancel()
        loopJob = null
        setConnected(false)
    }

    /** Ferme la connexion actuelle (si elle existe) et retente tout de suite. */
    fun reconnectNow() {
        wake.trySend(Unit)
    }

    /** Envoie l'accusé de réception ; faux si aucune connexion n'est ouverte. */
    fun sendAck(messageId: String): Boolean {
        val ws = current.get() ?: return false
        if (!isConnected) return false
        return ws.send(DeviceEvent.ackCommand(messageId))
    }

    private fun setConnected(value: Boolean) {
        if (isConnected != value) {
            isConnected = value
            listener.onConnectionChanged(value)
        }
    }

    private suspend fun loop() {
        var failures = 0
        while (scope.isActive && !stopped) {
            val closed = Channel<Pair<Boolean, Int?>>(Channel.CONFLATED) // (s'était ouvert ?, code HTTP)
            val opened = AtomicReference(false)
            val ws = wsClient.newWebSocket(requestFactory(), object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    opened.set(true)
                    lastReceivedAt.set(clock())
                    setConnected(true)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    lastReceivedAt.set(clock())
                    val event = DeviceEvent.parse(text)
                    if (event == DeviceEvent.Stopped) stopped = true
                    listener.onEvent(event)
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    closed.trySend(opened.get() to null)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    val code = response?.code
                    if (!opened.get()) listener.onConnectFailure(code, t)
                    closed.trySend(opened.get() to code)
                }
            })
            current.set(ws)
            // Surveillance : ping applicatif et détection d'une connexion muette.
            val watchdog = scope.launch {
                while (isActive) {
                    delay(pingIntervalMs)
                    if (!opened.get()) continue
                    if (clock() - lastReceivedAt.get() > staleAfterMs) {
                        ws.cancel()
                        break
                    }
                    ws.send("ping")
                }
            }
            // Attend la fin de cette connexion ; une demande de reconnexion (retour du réseau) coupe
            // une connexion silencieuse depuis plus de 10 s, sinon la vérifie par un ping.
            var result: Pair<Boolean, Int?>? = null
            while (result == null) {
                select<Unit> {
                    closed.onReceive { result = it }
                    wake.onReceive {
                        if (opened.get()) {
                            if (clock() - lastReceivedAt.get() > 10_000) ws.cancel() else ws.send("ping")
                        }
                    }
                }
            }
            watchdog.cancel()
            current.compareAndSet(ws, null)
            setConnected(false)
            if (stopped) break
            val (wasOpen, code) = result ?: (false to null)
            failures = if (wasOpen) 0 else failures + 1
            val wait = when {
                wasOpen -> 500L
                code == 401 || code == 403 -> backoff.maxMs
                else -> backoff.delayMs(failures)
            }
            // Attente avant de rouvrir, interrompue par reconnectNow().
            withTimeoutOrNull(wait) { wake.receive() }
        }
        setConnected(false)
    }
}
