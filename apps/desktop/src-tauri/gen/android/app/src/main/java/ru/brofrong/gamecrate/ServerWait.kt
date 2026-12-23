package ru.brofrong.gamecrate

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.WebView
import androidx.core.content.ContextCompat

/** Ожидание сервера в свёрнутом приложении. Всё — в главном потоке. */
class ServerWait(private val activity: MainActivity) {
    var webView: WebView? = null

    /** Что показать в уведомлении, пока ждём; `null` — ждать нечего. */
    private var text: String? = null
    private var inBackground = false
    private var holding = false
    private var asked = false
    private val main = Handler(Looper.getMainLooper())

    private val lost = Runnable {
        release()
        alert("Место в очереди потеряно", "Откройте GameCrate и запустите игру ещё раз")
    }

    /**
     * Окно свёрнутого приложения становится невидимым уже после `onStop`, и Chromium замораживает
     * таймеры страницы. Говорим WebView, что его видно.
     */
    private val keepPageRunning = Runnable {
        if (holding) webView?.dispatchWindowVisibilityChanged(View.VISIBLE)
    }

    fun onStatus(text: String?, queued: Boolean, playing: Boolean) {
        this.text = text
        main.removeCallbacks(lost)
        if (queued && !inBackground) askPermission()
        if (!holding) return
        when {
            text != null -> QueueService.update(text)
            playing -> {
                release()
                alert("Игра запустилась", "Возвращайтесь — сервер ждёт вас")
            }
            // Перезагрузка страницы тоже сбрасывает статус, но ненадолго.
            else -> main.postDelayed(lost, LOST_AFTER_MS)
        }
    }

    /** «Сервер готов» от страницы; открытому приложению уведомление не нужно. */
    fun onReady(title: String, body: String) {
        if (!inBackground) return
        release()
        alert(title, body)
    }

    fun onStop() {
        inBackground = true
        val waiting = text ?: return
        holding = QueueService.start(activity, waiting)
        if (!holding) return
        webView?.onResume()
        main.postDelayed(keepPageRunning, HIDE_DELAY_MS)
    }

    fun onStart() {
        inBackground = false
        release()
        Notifications.clearAlert(activity)
    }

    fun onDestroy() = release()

    private fun release() {
        main.removeCallbacks(lost)
        main.removeCallbacks(keepPageRunning)
        if (!holding) return
        holding = false
        QueueService.stop()
        if (inBackground) {
            webView?.dispatchWindowVisibilityChanged(View.GONE)
            webView?.onPause()
        }
    }

    private fun alert(title: String, body: String) = Notifications.alert(activity, title, body)

    private fun askPermission() {
        if (asked || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        asked = true
        val permission = Manifest.permission.POST_NOTIFICATIONS
        val granted = ContextCompat.checkSelfPermission(activity, permission)
        if (granted == PackageManager.PERMISSION_GRANTED) return
        activity.requestPermissions(arrayOf(permission)) {}
    }

    private companion object {
        const val LOST_AFTER_MS = 30_000L
        const val HIDE_DELAY_MS = 1_000L
    }
}
