package ru.brofrong.gamecrate

import android.app.Notification
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.TimeUnit

/**
 * Не даёт Android усыпить свёрнутое приложение, пока оно ждёт сервер: место в очереди держит
 * страница, и без её heartbeat сервер отдаёт место через две минуты. Запускает и останавливает
 * [ServerWait].
 */
class QueueService : Service() {
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Уведомление обязательно, даже если ждать уже нечего: без него Android роняет приложение.
        ServiceCompat.startForeground(
            this,
            Notifications.WAIT_ID,
            Notifications.waiting(this, text.orEmpty()),
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            else 0,
        )
        running = this
        if (text == null) stopSelf() else stayAwake()
        return START_NOT_STICKY
    }

    /** С погашенным экраном процессор засыпает вместе с таймерами страницы. */
    private fun stayAwake() {
        if (wakeLock != null) return
        wakeLock = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gamecrate:queue")
            .apply { acquire(MAX_WAIT_MS) }
    }

    override fun onDestroy() {
        running = null
        wakeLock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    companion object {
        private val MAX_WAIT_MS = TimeUnit.HOURS.toMillis(4)

        private var running: QueueService? = null
        private var text: String? = null

        /** `false` — Android не разрешил (приложение уже слишком давно в фоне). */
        fun start(context: Context, text: String): Boolean {
            this.text = text
            return try {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, QueueService::class.java),
                )
                true
            } catch (_: IllegalStateException) {
                this.text = null
                false
            }
        }

        fun update(text: String) {
            this.text = text
            val service = running ?: return
            val shown: Notification = Notifications.waiting(service, text)
            service.getSystemService(NotificationManager::class.java)
                .notify(Notifications.WAIT_ID, shown)
        }

        /** Ещё не запустившийся сервис остановит себя сам: `stopService` в этот миг — падение. */
        fun stop() {
            text = null
            running?.stopSelf()
        }
    }
}
