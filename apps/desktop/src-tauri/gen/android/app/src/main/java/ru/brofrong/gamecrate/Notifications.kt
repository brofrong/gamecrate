package ru.brofrong.gamecrate

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat

object Notifications {
    const val WAIT_ID = 1
    private const val ALERT_ID = 2
    private const val WAIT_CHANNEL = "queue"
    private const val ALERT_CHANNEL = "ready"
    private const val ACCENT = 0xFF3A6CFF.toInt()

    fun waiting(context: Context, text: String): Notification =
        builder(context, WAIT_CHANNEL, "Очередь", NotificationManager.IMPORTANCE_LOW)
            .setContentTitle(text)
            .setContentText("Сообщим, когда сервер будет готов")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()

    /** Со звуком и всплывающей карточкой. */
    fun alert(context: Context, title: String, body: String) {
        val shown =
            builder(context, ALERT_CHANNEL, "Сервер готов", NotificationManager.IMPORTANCE_HIGH)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .build()
        manager(context).notify(ALERT_ID, shown)
    }

    fun clearAlert(context: Context) = manager(context).cancel(ALERT_ID)

    private fun manager(context: Context) =
        context.getSystemService(NotificationManager::class.java)

    private fun builder(
        context: Context,
        channel: String,
        name: String,
        importance: Int,
    ): NotificationCompat.Builder {
        manager(context).createNotificationChannel(NotificationChannel(channel, name, importance))
        val open = Intent(context, MainActivity::class.java)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(ACCENT)
            .setContentIntent(
                PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE)
            )
    }
}
