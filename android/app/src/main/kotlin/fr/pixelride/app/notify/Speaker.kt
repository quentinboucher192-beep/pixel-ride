package fr.pixelride.app.notify

import android.content.Context
import android.speech.tts.TextToSpeech
import java.util.Locale

/** Lecture vocale (facultative) des messages, en français. */
class Speaker(context: Context) : TextToSpeech.OnInitListener {
    private val tts = TextToSpeech(context.applicationContext, this)
    private val pending = mutableListOf<String>()

    @Volatile
    private var ready = false

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            tts.setLanguage(Locale.FRANCE)
            synchronized(pending) {
                ready = true
                pending.forEach(::speakNow)
                pending.clear()
            }
        }
    }

    fun say(text: String) {
        synchronized(pending) {
            if (ready) speakNow(text) else pending += text
        }
    }

    private fun speakNow(text: String) {
        tts.speak(text, TextToSpeech.QUEUE_ADD, null, "pixelride-${System.nanoTime()}")
    }

    fun shutdown() {
        tts.stop()
        tts.shutdown()
    }
}
