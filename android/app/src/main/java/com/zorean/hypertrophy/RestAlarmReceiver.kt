package com.zorean.hypertrophy

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat

class RestAlarmReceiver : BroadcastReceiver() {

    companion object {
        const val CHANNEL_ID = "zorean_rest_alarm"
        const val NOTIFICATION_ID = 4103
        const val EXTRA_TITLE = "title"
        const val EXTRA_BODY = "body"
        const val EXTRA_FIRE_AT = "fireAtMs"

        @Volatile
        private var lastDeliveredFireAtMs: Long = 0L
        private val deliveryLock = Any()

        fun deliverRestComplete(
            context: Context,
            title: String,
            body: String,
            fireAtMs: Long,
        ) {
            if (MainActivity.isAppInForeground) return

            synchronized(deliveryLock) {
                if (fireAtMs > 0L && fireAtMs == lastDeliveredFireAtMs) {
                    return
                }
                if (fireAtMs > 0L) {
                    lastDeliveredFireAtMs = fireAtMs
                }
            }

            ensureChannel(context)
            playDuckedChime(context)

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                context,
                2,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_zorean)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setDefaults(NotificationCompat.DEFAULT_VIBRATE)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()

            try {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.notify(NOTIFICATION_ID, notification)
            } catch (_: Exception) {
            }
        }

        private fun playDuckedChime(context: Context) {
            try {
                val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                var focusReq: AudioFocusRequest? = null
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    focusReq = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                        .setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                        )
                        .build()
                    am.requestAudioFocus(focusReq)
                }

                val tg = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 85)
                tg.startTone(ToneGenerator.TONE_PROP_BEEP2, 320)

                Handler(Looper.getMainLooper()).postDelayed({
                    try {
                        tg.release()
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusReq != null) {
                            am.abandonAudioFocusRequest(focusReq)
                        }
                    } catch (_: Exception) {
                    }
                }, 650L)
            } catch (_: Exception) {
            }
        }

        private fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                    val ch = NotificationChannel(
                        CHANNEL_ID,
                        "Rest Timer Alerts",
                        NotificationManager.IMPORTANCE_HIGH,
                    ).apply {
                        description = "Exact offline rest-complete alerts"
                        enableVibration(true)
                    }
                    nm.createNotificationChannel(ch)
                }
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        val title = intent.getStringExtra(EXTRA_TITLE) ?: "Rest Complete"
        val body = intent.getStringExtra(EXTRA_BODY) ?: "Time for your next set!"
        val fireAtMs = intent.getLongExtra(EXTRA_FIRE_AT, 0L)
        deliverRestComplete(context, title, body, fireAtMs)
    }
}
